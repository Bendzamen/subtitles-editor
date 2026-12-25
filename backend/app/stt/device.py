"""Pick the compute device. Torch is imported lazily: the server runs without it when STT is off."""

from __future__ import annotations

import importlib.util
from dataclasses import dataclass


@dataclass(frozen=True)
class DeviceInfo:
    type: str  # "cuda" | "mps" | "cpu"
    name: str
    memory_gb: float | None = None

    @property
    def accelerated(self) -> bool:
        return self.type != "cpu"


def stt_dependencies_installed() -> bool:
    return all(importlib.util.find_spec(m) is not None for m in ("torch", "transformers", "silero_vad", "onnxruntime"))


def detect_device(preference: str = "auto") -> DeviceInfo:
    """Resolve "auto" to cuda > mps > cpu, or honour an explicit choice.

    An explicit device that is missing raises instead of silently falling back: a GPU server quietly
    transcribing on CPU is a problem somebody should hear about.
    """
    import torch

    preference = (preference or "auto").lower()
    if preference not in {"auto", "cuda", "mps", "cpu"}:
        raise ValueError(f"Unknown STT_DEVICE {preference!r}; use auto, cuda, mps or cpu")

    has_cuda = torch.cuda.is_available()
    has_mps = torch.backends.mps.is_available()
    if preference == "cuda" and not has_cuda:
        raise RuntimeError("STT_DEVICE=cuda but PyTorch cannot see a CUDA GPU")
    if preference == "mps" and not has_mps:
        raise RuntimeError("STT_DEVICE=mps but Apple Metal (MPS) is not available")

    if preference == "cuda" or (preference == "auto" and has_cuda):
        props = torch.cuda.get_device_properties(0)
        return DeviceInfo("cuda", props.name, round(props.total_memory / 1e9, 1))
    if preference == "mps" or (preference == "auto" and has_mps):
        return DeviceInfo("mps", "Apple GPU (Metal)", None)
    return DeviceInfo("cpu", "CPU", None)


def pick_dtype(device: DeviceInfo):
    import torch

    if device.type == "cuda":
        return torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    if device.type == "mps":
        return torch.float16
    return torch.float32


def is_out_of_memory(error: BaseException) -> bool:
    """CUDA has its own exception for this; Metal raises a plain RuntimeError."""
    import torch

    return isinstance(error, torch.OutOfMemoryError) or (
        isinstance(error, RuntimeError) and "out of memory" in str(error).lower()
    )


def release_memory(device: DeviceInfo) -> None:
    import gc

    import torch

    gc.collect()
    if device.type == "cuda":
        torch.cuda.empty_cache()
    elif device.type == "mps":
        torch.mps.empty_cache()
