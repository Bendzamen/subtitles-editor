# Which speech-to-text model? (December 2026)

**Result:** use Cohere Transcribe 2 where it covers the language, Parakeet Ultra for Slovak, Czech and the rest of Europe, and Whisper large-v3 turbo for everything else. Compared with Whisper large-v3, which this project used before, errors drop by about a third in Slovak, less in Czech and English, and not at all in German. The bigger differences are speed and memory.

## Measured on this project

30 clips per language from Google's FLEURS test set, on an Apple M3 Pro (Metal). WER is the share of words that are wrong, so lower is better. Speed is how many seconds of sound are done per second.

| Model | English | Slovak | Czech | German | Speed |
|---|---|---|---|---|---|
| Whisper large-v3 (used before) | 5.4% | 10.7% | 12.4% | **3.5%** | about 6x |
| Whisper base | 12.4% | 64.9% | 74.5% | 21.3% | 69–141x |
| Whisper large-v3 turbo | 5.5% | 10.0% | 13.2% | 9.0% | 17–24x |
| Parakeet Ultra | 4.9% | **6.8%** | **10.0%** | 4.4% | 74–123x |
| Cohere Transcribe 2 | **3.9%** | not covered | not covered | 3.8% | 9–30x |

How far to trust this: 30 clips is a small sample, so differences of a point or so mean little. Large-v3 was run with MLX, one clip at a time and without beam search. The earlier version of this project used faster-whisper, which searches wider and may do slightly better, and its speed on an NVIDIA card was not measured. In English and German, Cohere and Parakeet are close, and Parakeet is several times faster. Published results agree with these: Parakeet Ultra reports 7.0% for Slovak and 10.0% for Czech on FLEURS, and Cohere reports 4.4% on the Open ASR Leaderboard.

## What else was considered

| Model | Why not |
|---|---|
| Parakeet TDT v3 (NVIDIA) | Parakeet Ultra is a fine-tuned version of it with fewer errors (9.6% against 11.6% across 25 languages) |
| Qwen3-ASR | No Slovak, and word times for only 11 languages |
| Nemotron 3.5 streaming | 21–28% errors on Slovak |
| dots.scribe | 63 GB, Chinese and English only |

## Why the subtitles are better, beyond the model

1. **Silence is removed first.** Silero VAD finds speech and cuts at pauses. The models never see silence or music, which is where Whisper makes up sentences.
2. **Words are timed one by one** and kept out of pauses, then grouped into subtitles by sentence, clause, length and reading speed.
3. **All models share one PyTorch path**, so CUDA, Apple and CPU run the same code.

## Checked end to end

A film was assembled from clips at known times, with 12 seconds of noise and a chord in the middle. Each subtitle's start was compared with the true start of the speech, using only clips where that moment is unambiguous.

| Model | Device | Words wrong | Largest start error | Text invented in the noise |
|---|---|---|---|---|
| Parakeet Ultra, Slovak | Apple GPU | 9.0% | 0.14 s | none |
| Parakeet Ultra, Slovak | CPU | 9.0% | 0.14 s | none |
| Whisper turbo, Slovak | Apple GPU | 12.4% | 0.14 s | none |
| Cohere 2, English | Apple GPU | 4.4% | 0.03 s | none |

One hour of Slovak speech took 44 seconds on the Apple GPU with Parakeet Ultra.

**CUDA has not been run on a real card**, because none was available. What was checked: the device choice, recovery from full memory (simulated), the CUDA package set for Linux, and that all three models give the same results in `bfloat16`, the number format used on CUDA. Run `pytest -m model -s` on the server to confirm.

## Sources

- Models: [Parakeet Ultra](https://huggingface.co/moondream/parakeet-ultra), [Parakeet TDT v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3), [Cohere Transcribe 2](https://huggingface.co/CohereLabs/cohere-transcribe-2.0), [Whisper large-v3 turbo](https://huggingface.co/openai/whisper-large-v3-turbo), [Qwen3-ASR](https://huggingface.co/Qwen/Qwen3-ASR-1.7B), [Nemotron 3.5](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b), [dots.scribe](https://huggingface.co/dots-studio/dots.scribe)
- Papers: [Canary and Parakeet](https://arxiv.org/abs/2509.14128), [Open ASR Leaderboard](https://arxiv.org/pdf/2510.06961), [Qwen3-ASR](https://arxiv.org/html/2601.21337)
- [Whisper inventing text in silence](https://github.com/openai/whisper/discussions/679)

Licences: Cohere Transcribe 2 is Apache 2.0, Whisper is MIT, Parakeet Ultra is CC BY 4.0 (credit NVIDIA and Moondream).
To repeat the benchmark: `backend/scripts/fetch_fleurs.py`, then `backend/scripts/bench_stt.py`.
