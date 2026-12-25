"""The real pipeline with real models: words, timing and silence. Slow, so it runs only when asked for:

    .venv/bin/python scripts/fetch_fleurs.py --out DIR
    FLEURS_DIR=DIR .venv/bin/python -m pytest -m model -s

STT_DEVICE picks the hardware, so the same command checks a CUDA server.
"""

import json
import os
import re
import time
import unicodedata
from pathlib import Path

import numpy as np
import pytest

pytestmark = pytest.mark.model
SR = 16_000
DATA = Path(os.environ.get("FLEURS_DIR", "/nonexistent"))


@pytest.fixture(scope="module")
def service():
    if not DATA.exists():
        pytest.skip("set FLEURS_DIR; see the top of this file")
    from app.config import Settings
    from app.stt.service import SttService

    stt = SttService(Settings(_env_file=None, stt_device=os.environ.get("STT_DEVICE", "auto")))
    assert stt.enabled, stt.reason
    print(f"\ndevice: {stt.device}")
    return stt


def film(config, clips=8):
    """Clips at known times, with 12 s of noise and a chord after the third: no speech there.

    Returns the sound and (start, end, exact, text) for each clip. Many recordings have background noise as loud
    as the voice, so nobody knows exactly where their speech starts. Times are exact only where the recording is
    quiet for 0.3 s on both sides and a loose and a strict threshold agree; those clips are used first.
    """
    import soundfile as sf

    found = []
    for m in json.loads((DATA / config / "meta.json").read_text()):
        x = sf.read(DATA / config / Path(m["file"]).name, dtype="float32")[0]
        level = np.convolve(np.abs(x), np.ones(320) / 320, "same")
        loose, strict = (np.where(level > share * level.max())[0] for share in (0.06, 0.25))
        agree = max(strict[0] - loose[0], loose[-1] - strict[-1]) < 0.15 * SR
        quiet = min(loose[0], len(x) - loose[-1]) > 0.3 * SR
        found.append((bool(agree and quiet), x[loose[0] : loose[-1]], m["ref"]))
    found.sort(key=lambda c: not c[0])

    rng, parts, truth, t = np.random.default_rng(3), [np.zeros(3 * SR)], [], 3.0
    for i, (exact, x, ref) in enumerate(found[:clips]):
        extra = np.zeros(int(rng.uniform(1.0, 2.5) * SR))
        if i == 2:
            k = np.arange(12 * SR) / SR
            chord = sum(0.05 * np.sin(2 * np.pi * f * k) for f in (220, 277, 330))
            extra = np.concatenate([extra, 0.02 * rng.standard_normal(len(k)) + chord, extra])
        truth.append((t, t + len(x) / SR, exact, ref))
        parts += [x / np.abs(x).max() * 0.5, extra]
        t += (len(x) + len(extra)) / SR
    return (np.concatenate(parts) * 32767).astype("<i2"), truth


def words(text):
    return re.sub(r"[^\w\s]", " ", unicodedata.normalize("NFKC", text).lower()).split()


@pytest.mark.parametrize(
    ("config", "language", "model", "max_wer"),
    [
        ("sk_sk", "sk", "auto", 15),
        ("en_us", "en", "auto", 10),
        ("en_us", "auto", "auto", 10),
        ("sk_sk", "auto", "auto", 15),
        ("sk_sk", "sk", "whisper-large-v3-turbo", 18),
    ],
)
def test_transcript_timing_and_silence(service, config, language, model, max_wer):
    import jiwer

    pcm, truth = film(config)
    events = []
    began = time.perf_counter()
    service.transcribe(pcm, language, model, lambda kind, **d: events.append((kind, d)), lambda: None)
    took = time.perf_counter() - began
    cues = [c for kind, d in events if kind == "cues" for c in d["cues"]]
    chosen = next(d for kind, d in events if kind == "language")

    said = " ".join(words(" ".join(c["text"] for c in cues)))
    wer = 100 * jiwer.wer(" ".join(" ".join(words(ref)) for *_, ref in truth), said)
    first = [min(abs(c["start"] - start) for c in cues) for start, _, exact, _ in truth if exact]
    assert len(first) >= 3, "too few clips with exact times; fetch more"
    # A cue may linger after the last word for readability, so only a late start or an early end counts.
    early = [max(0, end - max(c["end"] for c in cues if c["start"] < end)) for _, end, exact, _ in truth if exact]
    print(
        f"{chosen['model']:>22} {chosen['language']} on {service.device.type}: WER {wer:.1f}%, "
        f"{len(first)} exact clips: start off by median {np.median(first):.2f}s max {max(first):.2f}s, end early by max {max(early):.2f}s, "
        f"{len(pcm) / SR / took:.0f}x realtime (including any model loading), {len(cues)} cues"
    )
    assert chosen["language"] == config[:2]
    assert wer < max_wer
    assert np.median(first) < 0.2 and max(first) < 0.6
    assert max(early) < 0.4
    quiet = (truth[2][1] + 2.6, truth[3][0] - 0.5)
    assert not [c for c in cues if c["start"] > quiet[0] and c["end"] < quiet[1]], "text invented in silence"
    for a, b in zip(cues, cues[1:]):
        assert a["end"] <= b["start"], (a, b)
    progress = [d["done"] / d["total"] for kind, d in events if kind == "progress"]
    assert progress == sorted(progress) and progress[-1] <= 1
