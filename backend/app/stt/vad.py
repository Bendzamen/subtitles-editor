"""Voice activity detection: find speech, then pack it into chunks the models can take.

Cutting at silences means no word is split between chunks, and non-speech is never shown to the model,
which is where Whisper-style models invent text.
"""

from __future__ import annotations

from bisect import bisect_right
from dataclasses import dataclass

import numpy as np

from .types import Word

SAMPLE_RATE = 16_000
_model = None


@dataclass(frozen=True)
class Span:
    start: float
    end: float

    @property
    def duration(self) -> float:
        return self.end - self.start


def detect_speech(audio: np.ndarray, progress=None) -> list[Span]:
    global _model
    import torch
    from silero_vad import get_speech_timestamps, load_silero_vad

    if _model is None:
        # ONNX, because the TorchScript build no longer loads on PyTorch 2.16 and later.
        _model = load_silero_vad(onnx=True)
    stamps = get_speech_timestamps(
        torch.from_numpy(audio),
        _model,
        sampling_rate=SAMPLE_RATE,
        threshold=0.4,
        min_speech_duration_ms=150,
        min_silence_duration_ms=250,
        speech_pad_ms=120,
        max_speech_duration_s=28,
        progress_tracking_callback=progress,
    )
    return [Span(s["start"] / SAMPLE_RATE, s["end"] / SAMPLE_RATE) for s in stamps]


def pack_spans(spans: list[Span], max_chunk: float = 28.0, max_gap: float = 1.5) -> list[Span]:
    """Join neighbouring speech into chunks of up to `max_chunk` seconds, for context and throughput."""
    chunks: list[Span] = []
    for span in spans:
        if chunks and span.end - chunks[-1].start <= max_chunk and span.start - chunks[-1].end <= max_gap:
            chunks[-1] = Span(chunks[-1].start, span.end)
        else:
            chunks.append(span)
    return chunks


def fit_to_speech(words: list[Word], speech: list[Span], sliver: float = 0.2) -> list[Word]:
    """Keep words out of pauses. Models, Whisper above all, stretch a word over the silence beside it."""
    starts = [s.start for s in speech]
    for w in words:
        first = max(0, bisect_right(starts, w.start) - 1)
        touched = [s for s in speech[first : bisect_right(starts, w.end)] if s.end > w.start and s.start < w.end]
        # Drop slivers at either side of a pause: the word belongs to the speech that holds most of it.
        while len(touched) > 1:
            left = touched[0].end - max(w.start, touched[0].start)
            right = min(w.end, touched[-1].end) - touched[-1].start
            if min(left, right) > sliver:
                break
            touched.pop(0 if left < right else -1)
        if touched:  # otherwise the detector missed this word, and the model's own times are all there is
            w.start = max(w.start, touched[0].start)
            w.end = min(w.end, touched[-1].end)
    return words
