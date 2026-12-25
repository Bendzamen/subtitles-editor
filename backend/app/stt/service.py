"""Owns the loaded models and runs the transcription pipeline."""

from __future__ import annotations

import logging
import threading
import time
from collections import Counter, OrderedDict
from collections.abc import Callable, Iterator

import numpy as np

from ..audio import SAMPLE_RATE, to_float
from ..config import Settings
from ..jobs import UserError
from .catalog import LANGUAGES, MODELS, Model, choose_model, enabled_models
from .device import DeviceInfo, detect_device, is_out_of_memory, release_memory, stt_dependencies_installed
from .engines import FAMILIES, Engine, is_downloaded
from .segment import CueStyle, words_to_cues
from .types import ChunkResult, Word
from .vad import Span, detect_speech, fit_to_speech, pack_spans

log = logging.getLogger("subtitles.stt")

WINDOW_SECONDS = 240  # audio is scanned a window at a time, so the first cues appear quickly
LANGUAGE_DETECTOR = "whisper-large-v3-turbo"


def _quiet_libraries() -> None:
    """Transformers prints progress bars and notes about unused weights that mean nothing to an operator."""
    import warnings

    from huggingface_hub.utils import disable_progress_bars
    from transformers.utils import logging as transformers_logging

    disable_progress_bars()
    transformers_logging.disable_progress_bar()
    transformers_logging.set_verbosity_error()
    warnings.filterwarnings("ignore", message="Using the model-agnostic default `max_length`")


class SttService:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.device: DeviceInfo | None = None
        self.reason: str | None = None  # why STT is off, in words for the user
        self.models: dict[str, Model] = {}
        self._engines: OrderedDict[str, Engine] = OrderedDict()
        self._lock = threading.RLock()
        self._last_used = time.monotonic()

        if not settings.stt_enabled:
            self.reason = "Speech-to-text is turned off on this server."
        elif not stt_dependencies_installed():
            self.reason = "Speech-to-text is not installed on this server."
        else:
            try:
                self.models = enabled_models(settings.stt_models)
                self.device = detect_device(settings.stt_device)
            except (RuntimeError, ValueError) as error:
                log.error("Speech-to-text is unavailable: %s", error)
                self.reason = "Speech-to-text is not available: the server's compute device is not ready."

    @property
    def enabled(self) -> bool:
        return self.device is not None

    @property
    def max_loaded(self) -> int:
        return self.settings.stt_max_loaded or (1 if self.device.type == "cpu" else 2)

    def describe(self) -> dict:
        if not self.enabled:
            return {"enabled": False, "reason": self.reason}
        covered = {code for m in self.models.values() for code in m.languages}
        return {
            "enabled": True,
            "device": {"type": self.device.type, "name": self.device.name},
            "models": [
                {"id": m.id, "label": m.label, "blurb": m.blurb, "languages": sorted(m.languages)}
                for m in self.models.values()
            ],
            "languages": [{"code": c, "name": n} for c, n in LANGUAGES.items() if c in covered],
            "can_detect_language": LANGUAGE_DETECTOR in self.models,
            "max_audio_mb": self.settings.max_audio_mb,
        }

    # -- models ------------------------------------------------------------------------------------
    def _engine(self, model: Model, on_load: Callable[[str, Model], None]) -> Engine:
        with self._lock:
            if model.id in self._engines:
                self._engines.move_to_end(model.id)
                return self._engines[model.id]
            _quiet_libraries()
            on_load("loading" if is_downloaded(model.repo, model.revision) else "downloading", model)
            while len(self._engines) >= self.max_loaded:
                self._unload(next(iter(self._engines)))
            engine = FAMILIES[model.family](model.repo, self.device, model.revision)
            began = time.perf_counter()
            try:
                engine.load()
            except RuntimeError as error:
                if not is_out_of_memory(error) or not self._engines:
                    raise
                log.warning("%s does not fit next to the loaded models; unloading them", model.id)
                for other in list(self._engines):
                    self._unload(other)
                engine.load()
            log.info("Loaded %s on %s in %.1fs", model.id, self.device.type, time.perf_counter() - began)
            self._engines[model.id] = engine
            return engine

    def _unload(self, model_id: str) -> None:
        engine = self._engines.pop(model_id)
        engine.model = None
        del engine
        release_memory(self.device)
        log.info("Unloaded %s", model_id)

    def unload_idle(self) -> None:
        if not self._engines or time.monotonic() - self._last_used < self.settings.stt_idle_unload_seconds:
            return
        # Skip this round if a job holds the lock; it will be tried again.
        if self._lock.acquire(blocking=False):
            try:
                for model_id in list(self._engines):
                    self._unload(model_id)
            finally:
                self._lock.release()

    # -- pipeline ----------------------------------------------------------------------------------
    def transcribe(
        self,
        pcm: np.ndarray,
        language: str,
        model_id: str,
        emit: Callable[..., None],
        check_cancelled: Callable[[], None],
    ) -> None:
        """Blocking. Emits stage, language, progress and cues events as it goes."""
        with self._lock:
            try:
                self._transcribe(pcm, language, model_id, emit, check_cancelled)
            finally:
                self._last_used = time.monotonic()

    def _transcribe(self, pcm, language, model_id, emit, check_cancelled) -> None:
        total = len(pcm) / SAMPLE_RATE

        def on_load(stage: str, model: Model) -> None:
            emit("stage", stage=stage, model=model.label, gb=model.download_gb)

        emit("stage", stage="listening")
        packs = iter_speech(pcm, check_cancelled)
        first = next(packs, None)
        if first is None:
            raise UserError("No speech was found in this audio.")

        detected = language == "auto"
        if detected:
            language = self._detect_language(pcm, first[0], on_load)
            check_cancelled()
        model = self.models.get(model_id) if model_id != "auto" else choose_model(language, self.models)
        if model is None or language not in model.languages:
            name = LANGUAGES.get(language, language)
            raise UserError(f"None of the enabled models can transcribe {name}. Pick another language or model.")

        engine = self._engine(model, on_load)
        emit("language", language=language, name=LANGUAGES.get(language, language), detected=detected, model=model.label)
        emit("stage", stage="transcribing")

        style = CueStyle.for_language(language)
        size = self.settings.stt_batch_size or engine.batch_size()
        carry: list[Word] = []
        last_end = 0.0
        while first is not None:
            chunks, scanned, speech = first
            for i in range(0, len(chunks), size):
                check_cancelled()
                batch = chunks[i : i + size]
                results = self._run(engine, [_slice(pcm, c) for c in batch], language)
                for chunk, result in zip(batch, results):
                    words = [
                        Word(w.text, chunk.start + w.start, min(chunk.start + max(w.end, w.start + 0.05), total))
                        for w in result.words
                    ]
                    carry.extend(fit_to_speech(words, speech))
                # Keep an unfinished sentence back so that a cue can run on into the next batch.
                ready, carry = split_finished(carry)
                last_end = self._emit_cues(emit, ready, language, style, last_end, carry)
                emit("progress", done=round(batch[-1].end, 2), total=round(total, 2))
            emit("progress", done=round(scanned, 2), total=round(total, 2))
            first = next(packs, None)
        self._emit_cues(emit, carry, language, style, last_end, [], total)

    def _run(self, engine: Engine, audio: list[np.ndarray], language: str) -> list[ChunkResult]:
        """Transcribe a batch, in halves if the graphics card has too little memory for all of it."""
        try:
            return engine.transcribe(audio, language)
        except RuntimeError as error:
            if not is_out_of_memory(error):
                raise
        # Outside the except block, or the traceback would keep the failed batch in memory.
        release_memory(self.device)
        if len(audio) == 1:
            raise UserError("The server's graphics card has too little free memory. Try a smaller model.")
        log.warning("Out of memory with %d chunks at once; halving. Set STT_BATCH_SIZE to avoid this.", len(audio))
        half = len(audio) // 2
        return self._run(engine, audio[:half], language) + self._run(engine, audio[half:], language)

    @staticmethod
    def _emit_cues(emit, words, language, style, last_end, following, total=None) -> float:
        if not words:
            return last_end
        ceiling = following[0].start - style.min_gap if following else total
        floor = last_end + style.min_gap if last_end else 0.0
        cues = words_to_cues(words, language, style, not_before=floor, not_after=ceiling)
        if not cues:
            return last_end
        emit("cues", cues=cues)
        return cues[-1]["end"]

    def _detect_language(self, pcm, chunks: list[Span], on_load) -> str:
        if LANGUAGE_DETECTOR not in self.models:
            raise UserError("This server cannot detect the language. Choose the spoken language and try again.")
        engine = self._engine(MODELS[LANGUAGE_DETECTOR], on_load)
        # Vote over a few separate stretches of speech: an intro may be in another language.
        longest = sorted(chunks, key=lambda c: -c.duration)[:3]
        votes = Counter()
        for chunk in longest:
            code = engine.detect_language(_slice(pcm, chunk))
            if code:
                votes[{"nn": "no", "yue": "zh"}.get(code, code)] += min(chunk.duration, 30)
        if not votes:
            raise UserError("The spoken language could not be recognised. Choose it and try again.")
        return votes.most_common(1)[0][0]


def _slice(pcm: np.ndarray, span: Span) -> np.ndarray:
    return to_float(pcm[int(span.start * SAMPLE_RATE) : int(span.end * SAMPLE_RATE)])


def split_finished(words: list[Word], max_hold: float = 12.0) -> tuple[list[Word], list[Word]]:
    """Split into (complete sentences, unfinished tail). A long tail is released anyway."""
    for i in range(len(words) - 1, -1, -1):
        if words[i].text.rstrip("\"'”’»)]").endswith((".", "!", "?", "…", "。", "！", "？", "؟", "।")):
            tail = words[i + 1 :]
            if tail and tail[-1].end - tail[0].start > max_hold:
                return words, []
            return words[: i + 1], tail
    if words and words[-1].end - words[0].start > max_hold:
        return words, []
    return [], words


def iter_speech(pcm: np.ndarray, check_cancelled, window: float = WINDOW_SECONDS) -> Iterator[tuple[list[Span], float, list[Span]]]:
    """Yield (chunks for the model, seconds scanned so far, exact speech), one window of audio at a time."""
    total = len(pcm) / SAMPLE_RATE
    position = 0.0
    while position < total:
        check_cancelled()
        end = min(position + window, total)
        spans = [
            Span(position + s.start, position + s.end)
            for s in detect_speech(_slice(pcm, Span(position, end)))
        ]
        following = end
        if end < total and spans and spans[-1].end > end - 1.0 and spans[-1].start > position:
            following = spans.pop().start  # speech touching the edge is rescanned whole next time
        if spans:
            yield pack_spans(spans), following, spans
        position = following
