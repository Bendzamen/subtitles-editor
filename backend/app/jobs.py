"""Background jobs with a resumable event log, shared fairly between sessions."""

from __future__ import annotations

import asyncio
import logging
import secrets
import shutil
import threading
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path

log = logging.getLogger("subtitles.jobs")

FINAL = {"done", "error", "cancelled"}


class JobCancelled(Exception):
    pass


class UserError(Exception):
    """An expected failure whose message can be shown to the user as it is."""


class LimitReached(Exception):
    pass


@dataclass(eq=False)
class Job:
    id: str
    session: str
    kind: str
    lane: str
    run: Callable[[Job], Awaitable[None]]
    loop: asyncio.AbstractEventLoop
    folder: Path | None = None
    state: str = "queued"
    created: float = field(default_factory=time.time)
    finished: float | None = None
    events: list[dict] = field(default_factory=list)
    cancelled: threading.Event = field(default_factory=threading.Event)
    task: asyncio.Task | None = None
    _changed: asyncio.Event = field(default_factory=asyncio.Event)

    def emit(self, type_: str, **data) -> None:
        """Append an event. Safe to call from worker threads."""
        try:
            on_loop = asyncio.get_running_loop() is self.loop
        except RuntimeError:
            on_loop = False
        if on_loop:
            self._append(type_, data)
        else:
            self.loop.call_soon_threadsafe(self._append, type_, data)

    def _append(self, type_: str, data: dict) -> None:
        if self.state in FINAL:
            return
        # Only the newest progress matters, but its slot stays so that event ids never shift.
        self.events.append({"type": type_, **data})
        if type_ in FINAL:
            self.state, self.finished = type_, time.time()
        self._wake()

    def _wake(self) -> None:
        self._changed.set()
        self._changed = asyncio.Event()

    def check_cancelled(self) -> None:
        if self.cancelled.is_set():
            raise JobCancelled

    async def stream(self, after: int = 0) -> AsyncIterator[tuple[int, dict] | None]:
        """Yield (event id, event) from `after` on, and None as a keep-alive when nothing happens."""
        index = max(0, after)
        while True:
            changed = self._changed
            while index < len(self.events):
                event = self.events[index]
                index += 1
                stale = event["type"] == "progress" and any(
                    e["type"] == "progress" for e in self.events[index:]
                )
                if not stale:
                    yield index, event
            if self.state in FINAL:
                return
            try:
                await asyncio.wait_for(changed.wait(), timeout=15)
            except TimeoutError:
                yield None


class JobManager:
    """Runs jobs in lanes. A lane has a fixed width: one for the GPU, a few for translation."""

    def __init__(self, lanes: dict[str, int], per_session: int, max_queue: int, ttl: float):
        self.lanes = lanes
        self.per_session = per_session
        self.max_queue = max_queue
        self.ttl = ttl
        self.jobs: dict[str, Job] = {}
        self._last_served: dict[tuple[str, str], float] = {}

    # -- queries -----------------------------------------------------------------------------------
    def get(self, job_id: str, session: str) -> Job | None:
        job = self.jobs.get(job_id)
        return job if job and secrets.compare_digest(job.session, session) else None

    def active(self, session: str | None = None) -> list[Job]:
        return [
            j for j in self.jobs.values()
            if j.state not in FINAL and (session is None or j.session == session)
        ]  # fmt: skip

    def _queue(self, lane: str) -> list[Job]:
        """Queued jobs in the order they will run: sessions take turns, oldest job first in each."""
        waiting = [j for j in self.jobs.values() if j.lane == lane and j.state == "queued"]
        by_session: dict[str, list[Job]] = {}
        for job in sorted(waiting, key=lambda j: j.created):
            by_session.setdefault(job.session, []).append(job)
        order: list[Job] = []
        running = [j.session for j in self.jobs.values() if j.lane == lane and j.state == "running"]
        while by_session:
            for session in sorted(
                by_session,
                key=lambda s: (s in running, self._last_served.get((lane, s), 0), by_session[s][0].created),
            ):
                order.append(by_session[session].pop(0))
                if not by_session[session]:
                    del by_session[session]
        return order

    # -- changes -----------------------------------------------------------------------------------
    def check_capacity(self, session: str) -> None:
        if len(self.active(session)) >= self.per_session:
            raise LimitReached("You already have the maximum number of jobs running. Wait for one or cancel it.")
        if len(self.active()) >= self.max_queue:
            raise LimitReached("The server is busy right now. Try again in a few minutes.")

    def submit(self, session: str, kind: str, lane: str, run, folder: Path | None = None) -> Job:
        self.check_capacity(session)
        job = Job(secrets.token_urlsafe(12), session, kind, lane, run, asyncio.get_running_loop(), folder)
        self.jobs[job.id] = job
        self._dispatch(lane)
        return job

    def cancel(self, job: Job) -> None:
        if job.state in FINAL:
            return
        job.cancelled.set()
        if job.state == "queued":
            job.emit("cancelled")
            self._cleanup(job)
            self._dispatch(job.lane)
        elif job.lane != "stt" and job.task:
            job.task.cancel()  # async work stops at once; worker threads stop between batches

    def _dispatch(self, lane: str) -> None:
        running = sum(1 for j in self.jobs.values() if j.lane == lane and j.state == "running")
        queue = self._queue(lane)
        while queue and running < self.lanes[lane]:
            job = queue.pop(0)
            job.state = "running"
            self._last_served[(lane, job.session)] = time.monotonic()
            job.task = asyncio.create_task(self._execute(job))
            running += 1
        for position, job in enumerate(queue, start=1):
            last = next((e for e in reversed(job.events) if e["type"] == "queued"), None)
            if not last or last["position"] != position:
                job.emit("queued", position=position)

    async def _execute(self, job: Job) -> None:
        try:
            job.check_cancelled()
            await job.run(job)
            await asyncio.sleep(0)  # let events queued from worker threads land first
            if job.state not in FINAL:
                job.emit("cancelled" if job.cancelled.is_set() else "done")
        except (JobCancelled, asyncio.CancelledError):
            job.emit("cancelled")
        except UserError as error:
            job.emit("error", message=str(error))
        except Exception:
            log.exception("Job %s failed", job.id)
            job.emit("error", message="Something went wrong on the server. The details are in its log.")
        finally:
            self._cleanup(job)
            self._dispatch(job.lane)

    @staticmethod
    def _cleanup(job: Job) -> None:
        if job.folder:
            shutil.rmtree(job.folder, ignore_errors=True)

    def prune(self) -> None:
        now = time.time()
        for job in [j for j in self.jobs.values() if j.finished and now - j.finished > self.ttl]:
            del self.jobs[job.id]
        live = {j.session for j in self.jobs.values()}
        self._last_served = {k: v for k, v in self._last_served.items() if k[1] in live}

    async def shutdown(self) -> None:
        for job in self.active():
            job.cancelled.set()
            if job.task:
                job.task.cancel()
        await asyncio.gather(*(j.task for j in self.jobs.values() if j.task), return_exceptions=True)
