from __future__ import annotations

import asyncio
import json
import logging
import shutil
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from .audio import AudioError, decode_to_pcm
from .config import get_settings
from .jobs import Job, JobManager, LimitReached, UserError
from .ratelimit import RateLimit
from .sessions import session_id
from .stt.service import SttService
from .translate import check_server, translate_cues

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("subtitles")

Session = Annotated[str, Depends(session_id)]


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    # Audio left behind by a crash. Only this app's own job folders are touched.
    for leftover in settings.data_dir.glob("job-*"):
        shutil.rmtree(leftover, ignore_errors=True)
    app.state.stt = await asyncio.to_thread(SttService, settings)
    app.state.jobs = JobManager(
        lanes={"stt": 1, "translate": 4},
        per_session=settings.max_jobs_per_session,
        max_queue=settings.max_queue,
        ttl=settings.job_ttl_seconds,
    )
    stt = app.state.stt
    log.info("Speech-to-text: %s", f"on ({stt.device.type}: {stt.device.name})" if stt.enabled else stt.reason)
    log.info("Translation: %s", "on" if settings.translation_enabled else "off")

    async def housekeeping():
        while True:
            await asyncio.sleep(60)
            app.state.jobs.prune()
            await asyncio.to_thread(stt.unload_idle)

    background = [asyncio.create_task(housekeeping())]
    if settings.translation_enabled:
        background.append(asyncio.create_task(check_server(settings)))
    yield
    for task in background:
        task.cancel()
    await app.state.jobs.shutdown()


app = FastAPI(title="Subtitle Studio", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")
app.add_middleware(RateLimit)

if get_settings().origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=get_settings().origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "DELETE"],
        allow_headers=["Content-Type", "Last-Event-ID"],
    )


@app.exception_handler(LimitReached)
async def limit_reached(_: Request, error: LimitReached):
    return JSONResponse({"detail": str(error)}, status_code=429)


def job_view(job: Job) -> dict:
    return {"id": job.id, "kind": job.kind, "state": job.state}


def own_job(job_id: str, request: Request, session: Session) -> Job:
    job = request.app.state.jobs.get(job_id, session)
    if job is None:
        raise HTTPException(404, "This job does not exist any more.")
    return job


OwnJob = Annotated[Job, Depends(own_job)]


@app.get("/health")
@app.get("/api/health", include_in_schema=False)
async def health():
    return {"status": "ok"}


@app.get("/api/status")
async def status(request: Request, session: Session):
    """What this server can do, plus the caller's own unfinished jobs."""
    settings = get_settings()
    return {
        "stt": request.app.state.stt.describe(),
        "translation": {"enabled": settings.translation_enabled},
        "jobs": [job_view(j) for j in request.app.state.jobs.active(session)],
    }


@app.post("/api/transcriptions", status_code=202)
async def create_transcription(
    request: Request,
    session: Session,
    audio: Annotated[UploadFile, File()],
    language: Annotated[str, Form()] = "auto",
    model: Annotated[str, Form()] = "auto",
):
    stt: SttService = request.app.state.stt
    jobs: JobManager = request.app.state.jobs
    settings = get_settings()
    if not stt.enabled:
        raise HTTPException(503, stt.reason)
    if model != "auto" and model not in stt.models:
        raise HTTPException(422, "This model is not available on the server.")
    known = {code for m in stt.models.values() for code in m.languages}
    if language != "auto" and language not in known:
        raise HTTPException(422, "This language is not available on the server.")
    if model != "auto" and language != "auto" and language not in stt.models[model].languages:
        raise HTTPException(422, f"{stt.models[model].label} does not support this language.")
    jobs.check_capacity(session)  # before storing anything

    folder = Path(tempfile.mkdtemp(prefix="job-", dir=settings.data_dir))
    try:
        source, size = folder / "upload", 0
        with source.open("wb") as out:
            while block := await audio.read(1 << 20):
                size += len(block)
                if size > settings.max_audio_mb << 20:
                    raise HTTPException(413, f"The audio is larger than the {settings.max_audio_mb} MB limit.")
                await asyncio.to_thread(out.write, block)
        if not size:
            raise HTTPException(422, "The audio file is empty.")

        def work(job: Job) -> None:
            job.emit("stage", stage="decoding")
            try:
                pcm = decode_to_pcm(source, folder / "audio.pcm", settings.max_audio_hours * 3600)
            except AudioError as error:
                raise UserError(str(error)) from error
            source.unlink(missing_ok=True)
            stt.transcribe(pcm, language, model, job.emit, job.check_cancelled)

        async def run(job: Job) -> None:
            await asyncio.to_thread(work, job)

        return job_view(jobs.submit(session, "transcription", "stt", run, folder))
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise


class TranslationRequest(BaseModel):
    texts: list[Annotated[str, Field(max_length=2000)]] = Field(min_length=1, max_length=10_000)
    target: str = Field(min_length=2, max_length=60, pattern=r"^[\w ()\-]+$")


@app.post("/api/translations", status_code=202)
async def create_translation(body: TranslationRequest, request: Request, session: Session):
    settings = get_settings()
    if not settings.translation_enabled:
        raise HTTPException(503, "Translation is not set up on this server.")

    async def run(job: Job) -> None:
        done = 0
        total = sum(1 for t in body.texts if t.strip())
        job.emit("stage", stage="translating")

        def on_batch(lines: dict[int, str]) -> None:
            nonlocal done
            done += len(lines)
            job.emit("lines", lines=[{"index": i, "text": t} for i, t in sorted(lines.items())])
            job.emit("progress", done=done, total=total)

        failed = await translate_cues(body.texts, body.target, settings, on_batch)
        if len(failed) == total and total:
            raise UserError("The translation model did not return usable text. Try another OPENAI_MODEL.")
        job.emit("done", failed=failed)

    return job_view(request.app.state.jobs.submit(session, "translation", "translate", run))


@app.get("/api/jobs/{job_id}/events")
async def job_events(job: OwnJob, last_event_id: Annotated[str | None, Header()] = None, after: int = 0):
    """Server-sent events. Reconnecting with Last-Event-ID (or ?after=) carries on where it stopped."""
    start = int(last_event_id) if last_event_id and last_event_id.isdigit() else after

    async def body():
        async for item in job.stream(start):
            if item is None:
                yield ": keep-alive\n\n"
            else:
                index, event = item
                yield f"id: {index}\ndata: {json.dumps(event, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        body(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@app.delete("/api/jobs/{job_id}", status_code=204)
async def cancel_job(job: OwnJob, request: Request):
    request.app.state.jobs.cancel(job)
