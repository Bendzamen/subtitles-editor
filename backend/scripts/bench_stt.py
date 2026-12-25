"""Compare STT models on FLEURS clips: WER, CER and speed.

    .venv/bin/python scripts/bench_stt.py --data DIR --family parakeet --repo moondream/parakeet-ultra --langs sk en

DIR holds one folder per FLEURS config (sk_sk, en_us, ...) with a meta.json of [{file, ref}].
"""

import argparse
import json
import re
import sys
import time
import unicodedata
from pathlib import Path

import jiwer
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.stt.device import detect_device  # noqa: E402
from app.stt.engines import FAMILIES  # noqa: E402

CONFIGS = {"en": "en_us", "sk": "sk_sk", "cs": "cs_cz", "de": "de_de"}


def normalise(text: str) -> str:
    text = unicodedata.normalize("NFKC", text).lower()
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", " ", text)).strip()


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--data", type=Path, required=True)
    p.add_argument("--family", required=True, choices=FAMILIES)
    p.add_argument("--repo", required=True)
    p.add_argument("--langs", nargs="+", default=list(CONFIGS))
    p.add_argument("--device", default="auto")
    p.add_argument("--limit", type=int, default=30)
    p.add_argument("--batch", type=int)
    p.add_argument("--show", type=int, default=0)
    a = p.parse_args()

    device = detect_device(a.device)
    engine = FAMILIES[a.family](a.repo, device)
    t = time.perf_counter()
    engine.load()
    print(f"{a.repo} on {device.type}: loaded in {time.perf_counter() - t:.1f}s", flush=True)
    size = a.batch or engine.batch_size()

    for lang in a.langs:
        folder = a.data / CONFIGS[lang]
        meta = json.loads((folder / "meta.json").read_text())[: a.limit]
        clips = [sf.read(folder / Path(m["file"]).name, dtype="float32")[0] for m in meta]
        engine.transcribe([clips[0]], lang)  # warm up
        hyps, began = [], time.perf_counter()
        for i in range(0, len(clips), size):
            for r in engine.transcribe(clips[i : i + size], lang):
                hyps.append(" ".join(w.text for w in r.words))
        took = time.perf_counter() - began
        refs = [normalise(m["ref"]) for m in meta]
        norm = [normalise(h) for h in hyps]
        seconds = sum(map(len, clips)) / 16000
        print(
            json.dumps(
                {
                    "model": a.repo, "lang": lang, "n": len(refs),
                    "wer": round(100 * jiwer.wer(refs, norm), 2), "cer": round(100 * jiwer.cer(refs, norm), 2),
                    "rtfx": round(seconds / took, 1), "audio_s": round(seconds),
                }
            ),
            flush=True,
        )
        for r, h in list(zip(refs, hyps))[: a.show]:
            print("   REF", r, "\n   HYP", h)


if __name__ == "__main__":
    main()
