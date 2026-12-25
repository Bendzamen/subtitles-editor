"""Speech-to-text engines.

Every engine is a PyTorch / Transformers model, so CUDA, Apple MPS and CPU share one code path and
differ only in device, dtype and batch size. Each takes 16 kHz mono float32 chunks (30 s at most, cut
at silences by the pipeline) and returns words with times relative to the start of their chunk.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from pathlib import Path

import numpy as np

from .device import DeviceInfo, pick_dtype
from .types import ChunkResult, Word

SAMPLE_RATE = 16_000


def fetch_weights(repo: str, revision: str | None = None, local_only: bool = False) -> str:
    """Folder with the model files, downloading them on first use.

    Engines always load from this folder and never by repo name. By name, Transformers looks up optional
    files online, and when that fails (offline server, network trouble) it can silently fall back to a
    different tokenizer.
    """
    from huggingface_hub import snapshot_download

    return snapshot_download(
        repo,
        revision=revision,
        allow_patterns=["*.json", "*.txt", "*.jinja", "model*.safetensors"],
        ignore_patterns=["tests/*", "assets/*", "*fp32*"],
        local_files_only=local_only,
    )


def is_downloaded(repo: str, revision: str | None = None) -> bool:
    from huggingface_hub.errors import LocalEntryNotFoundError

    try:
        return any(Path(fetch_weights(repo, revision, local_only=True)).glob("model*.safetensors"))
    except LocalEntryNotFoundError:
        return False


class Engine(ABC):
    def __init__(self, repo: str, device: DeviceInfo, revision: str | None = None):
        self.repo = repo
        self.revision = revision
        self.device = device
        self.dtype = pick_dtype(device)

    @abstractmethod
    def load(self) -> None: ...

    @abstractmethod
    def transcribe(self, chunks: list[np.ndarray], language: str | None) -> list[ChunkResult]: ...

    def batch_size(self) -> int:
        return {"cuda": 8, "mps": 4}.get(self.device.type, 1)

    def _to_device(self, inputs):
        return inputs.to(self.device.type, dtype=self.dtype)


def merge_tokens(tokens: list[dict]) -> list[Word]:
    """Join sub-word tokens into words. Whitespace, on its own or in front of a token, starts a new word."""
    words: list[Word] = []
    space = True
    for t in tokens:
        text = t["token"].strip()
        space = space or t["token"][:1].isspace()
        if not text:  # numbers come as a lone space followed by digits
            continue
        if space:
            words.append(Word(text, t["start"], t["end"]))
        else:
            words[-1].text += text
            words[-1].end = max(words[-1].end, t["end"])
        space = False
    return words


class ParakeetEngine(Engine):
    """NVIDIA Parakeet TDT family: 25 European languages, word times straight from the transducer."""

    def load(self) -> None:
        from transformers import AutoTokenizer, ParakeetFeatureExtractor, ParakeetForTDT, ParakeetProcessor

        path = fetch_weights(self.repo, self.revision)
        # Parakeet Ultra ships without a preprocessor config, so these are NVIDIA's values for v3,
        # the model it was fine-tuned from.
        features = ParakeetFeatureExtractor(
            feature_size=128, sampling_rate=SAMPLE_RATE, hop_length=160, n_fft=512, win_length=400,
            preemphasis=0.97, padding_value=0.0, return_attention_mask=True,
        )  # fmt: skip
        self.processor = ParakeetProcessor(
            features, AutoTokenizer.from_pretrained(path), blank_token="<blank>", decoder_type="tdt"
        )
        self.model = ParakeetForTDT.from_pretrained(path, dtype=self.dtype).to(self.device.type).eval()
        # Nor does it ship a generation config, so mirror v3's: start from blank, and never pick one of
        # the duration outputs (which follow the vocabulary in the logits) as a token.
        config, generation = self.model.config, self.model.generation_config
        generation.decoder_start_token_id = config.blank_token_id
        generation.pad_token_id = config.pad_token_id
        generation.eos_token_id = self.processor.tokenizer.convert_tokens_to_ids("<|endoftext|>")
        generation.suppress_tokens = list(range(config.vocab_size, config.vocab_size + len(config.durations)))
        if self.device.type == "cpu":
            use_working_lstm()

    def transcribe(self, chunks, language):
        import torch

        inputs = self._to_device(self.processor(chunks, sampling_rate=SAMPLE_RATE))
        with torch.inference_mode():
            out = self.model.generate(**inputs, return_dict_in_generate=True)
        _, stamps = self.processor.decode(
            out.sequences.cpu(), durations=out.durations.cpu(), skip_special_tokens=True
        )
        return [ChunkResult(merge_tokens(s), language) for s in stamps]


def use_working_lstm() -> bool:
    """Some CPU builds of PyTorch (Apple chips, for one) cannot run an LSTM through oneDNN in inference mode.

    Parakeet's decoder is an LSTM, so try one and turn oneDNN off where it fails. Returns whether it is still on.
    """
    import torch

    try:
        with torch.inference_mode():
            torch.nn.LSTM(16, 16, batch_first=True)(torch.zeros(1, 1, 16))
    except RuntimeError:
        torch.backends.mkldnn.enabled = False
    return torch.backends.mkldnn.enabled


class CohereEngine(Engine):
    """Cohere Transcribe 2: 14 languages, best open WER, and a dedicated word-alignment head."""

    def load(self) -> None:
        from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

        path = fetch_weights(self.repo, self.revision)
        self.processor = AutoProcessor.from_pretrained(path)
        self.model = (
            AutoModelForSpeechSeq2Seq.from_pretrained(path, dtype=self.dtype).to(self.device.type).eval()
        )
        # Transformers falls back to the main tokenizer when the aligner's own cannot be loaded. Word times
        # would then be wrong, or crash on some letters, so refuse to run like that.
        p = self.processor
        if len(p.alignment_tokenizer) == len(p.tokenizer):
            raise RuntimeError(f"The alignment tokenizer of {self.repo} did not load")

    def transcribe(self, chunks, language):
        import torch

        inputs = self._to_device(
            self.processor.apply_transcription_request(chunks, language=language, transcript_mode="clean")
        )
        with torch.inference_mode():
            out = self.model.generate(**inputs, return_alignment_logits=True)
        index = inputs.get("audio_chunk_index")
        texts = self.processor.decode(out.sequences, skip_special_tokens=True, audio_chunk_index=index)
        aligned = self.processor.align_word_timestamps(
            texts, out.alignment_logits, inputs["attention_mask"], language=language, audio_chunk_index=index
        )
        results = []
        for item in aligned:
            words = [Word(c["text"].strip(), *map(float, c["timestamp"])) for c in item["chunks"]]
            results.append(ChunkResult([w for w in words if w.text], language))
        return results


class WhisperEngine(Engine):
    """OpenAI Whisper: about 99 languages. Used for whatever the two newer models do not cover."""

    def load(self) -> None:
        from transformers import AutoProcessor, WhisperForConditionalGeneration

        path = fetch_weights(self.repo, self.revision)
        self.processor = AutoProcessor.from_pretrained(path)
        self.model = (
            WhisperForConditionalGeneration.from_pretrained(path, dtype=self.dtype).to(self.device.type).eval()
        )

    def _features(self, chunks):
        return self._to_device(
            self.processor(chunks, sampling_rate=SAMPLE_RATE, return_tensors="pt", return_attention_mask=True)
        )

    def transcribe(self, chunks, language):
        import torch

        if not language:
            raise ValueError("Whisper needs a language; detect it first")
        encoded = []
        hook = self.model.model.encoder.register_forward_hook(lambda _m, _i, out: encoded.append(out[0]))
        try:
            with torch.inference_mode():
                sequences = self.model.generate(
                    **self._features(chunks), language=language, task="transcribe", return_timestamps=True
                )
        finally:
            hook.remove()
        first_special = self.processor.tokenizer.convert_tokens_to_ids("<|endoftext|>")
        texts = [[int(i) for i in row if int(i) < first_special] for row in sequences.cpu()]
        with torch.inference_mode():
            times = self._align(encoded[0], texts, [len(c) / SAMPLE_RATE for c in chunks], language)
        return [ChunkResult(self._words(ids, t), language) for ids, t in zip(texts, times)]

    def _align(self, encoded, texts: list[list[int]], durations: list[float], language: str) -> list[np.ndarray]:
        """Start time of every text token, plus the end of the last one.

        Runs the finished text through the decoder once and follows the cross-attention of Whisper's
        alignment heads through the audio. Transformers' own `return_token_timestamps` collects attention
        at every decoding step instead, which takes about three times as long as the transcription.
        """
        import torch

        tok, decoder = self.processor.tokenizer, self.model.model.decoder
        names = ("<|startoftranscript|>", f"<|{language}|>", "<|transcribe|>", "<|notimestamps|>")
        prefix = [tok.convert_tokens_to_ids(n) for n in names]
        end = tok.convert_tokens_to_ids("<|endoftext|>")
        longest = max(map(len, texts))
        rows = [prefix + ids + [end] * (longest - len(ids) + 1) for ids in texts]
        heads: dict[int, list[int]] = {}
        for layer, head in self.model.generation_config.alignment_heads:
            heads.setdefault(layer, []).append(head)

        weights, hooks = [], []

        def capture(which: list[int]):
            def hook(module, args, kwargs):
                hidden = args[0] if args else kwargs["hidden_states"]
                shape = (*hidden.shape[:2], module.num_heads, module.head_dim)
                q = module.q_proj(hidden).view(shape).transpose(1, 2)[:, which].float()
                k = module.k_proj(encoded).view(encoded.shape[0], -1, *shape[2:]).transpose(1, 2)[:, which].float()
                weights.append((q @ k.transpose(-1, -2) / module.head_dim**0.5).softmax(-1).cpu())

            return hook

        for layer, which in heads.items():
            attention = decoder.layers[layer].encoder_attn
            hooks.append(attention.register_forward_pre_hook(capture(which), with_kwargs=True))
        try:
            ids = torch.tensor(rows, device=self.device.type)
            decoder(input_ids=ids, encoder_hidden_states=encoded, use_cache=False)
        finally:
            for hook in hooks:
                hook.remove()

        attention = torch.cat(weights, dim=1).numpy()  # clip, head, token, audio frame of 20 ms
        out = []
        for clip, (text, duration) in enumerate(zip(texts, durations)):
            frames = max(1, min(attention.shape[-1], int(np.ceil(duration / 0.02))))
            first = len(prefix) - 1  # the position that predicts the first text token
            out.append(token_times(attention[clip, :, first : first + len(text) + 1, :frames]) * 0.02)
        return out

    def _words(self, ids: list[int], times: np.ndarray) -> list[Word]:
        # Decode cumulatively so that characters split across tokens come out whole.
        tok, tokens, pending, begin = self.processor.tokenizer, [], [], 0
        for n, token_id in enumerate(ids):
            if not pending:
                begin = n
            pending.append(token_id)
            text = tok.decode(pending)
            if "\ufffd" in text and n + 1 < len(ids):
                continue
            tokens.append({"token": text, "start": float(times[begin]), "end": float(times[n + 1])})
            pending = []
        return trim_stretched(merge_tokens(tokens))

    def detect_language(self, chunk: np.ndarray) -> str | None:
        import torch

        with torch.inference_mode():
            token = self.model.detect_language(input_features=self._features([chunk])["input_features"])[0]
        return self.processor.tokenizer.decode(int(token)).strip("<|>") or None


def token_times(attention: np.ndarray) -> np.ndarray:
    """Frame at which each token starts: a monotonic path through (head, token, frame) attention."""
    from scipy.ndimage import median_filter

    smooth = median_filter(attention, size=(1, 1, 7), mode="nearest")
    smooth = (smooth - smooth.mean(-2, keepdims=True)) / (smooth.std(-2, keepdims=True) + 1e-8)
    gain = smooth.mean(0)
    tokens, frames = gain.shape
    # best[t]: best total when frame t belongs to the current token. A token either keeps the previous
    # frame's token or takes over from the one before it, so each row needs only a running maximum.
    best = np.cumsum(gain[0])
    came = np.zeros((tokens, frames), dtype=np.int32)
    for i in range(1, tokens):
        total = np.cumsum(gain[i])
        # Entering at frame s costs what the row above had just before s (or at s, for a zero-length token).
        enter = np.concatenate([[best[0]], np.maximum(best[1:], best[:-1])]) - np.concatenate([[0.0], total[:-1]])
        running = np.maximum.accumulate(enter)
        came[i] = np.maximum.accumulate(np.where(enter >= running, np.arange(frames), 0))
        best = running + total
    starts = np.zeros(tokens)
    at = frames - 1
    for i in range(tokens - 1, 0, -1):
        at = int(came[i][at])
        starts[i] = at
    return starts


def trim_stretched(words: list[Word]) -> list[Word]:
    """Whisper stretches words next to a pause across the pause. Pull such words back to normal length."""
    if len(words) < 3:
        return words
    typical = float(np.median([w.end - w.start for w in words]))
    limit = max(0.5, 3 * min(0.7, typical))
    for i, w in enumerate(words):
        if w.end - w.start <= limit:
            continue
        ends_clause = w.text[-1:] in ".,!?…:;"
        if (i == 0 or words[i - 1].text[-1:] in ".!?…") and not ends_clause:
            w.start = w.end - limit
        else:
            w.end = w.start + limit
    return words


FAMILIES: dict[str, type[Engine]] = {
    "parakeet": ParakeetEngine,
    "cohere": CohereEngine,
    "whisper": WhisperEngine,
}
