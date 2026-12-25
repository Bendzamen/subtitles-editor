"""Decode uploaded audio to 16 kHz mono PCM on disk."""

from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np

SAMPLE_RATE = 16_000


class AudioError(ValueError):
    """The upload is not usable audio. The message is safe to show to the user."""


def decode_to_pcm(source: Path, target: Path, max_seconds: float) -> np.ndarray:
    """Decode with ffmpeg and return a read-only int16 memory map, so long files stay out of RAM.

    Input arrives on stdin and only the pipe protocol is allowed: a crafted playlist file therefore
    cannot make ffmpeg open other files or URLs on the server.
    """
    command = [
        "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "pipe",
        "-i", "pipe:0", "-map", "0:a:0", "-vn", "-sn", "-dn",
        "-t", str(max_seconds + 1), "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "s16le", "pipe:1",
    ]  # fmt: skip
    try:
        with source.open("rb") as stdin, target.open("wb") as stdout:
            run = subprocess.run(command, stdin=stdin, stdout=stdout, stderr=subprocess.PIPE, timeout=1800)
    except FileNotFoundError as error:
        raise AudioError("The server is missing ffmpeg, so it cannot read audio.") from error
    except subprocess.TimeoutExpired as error:
        raise AudioError("Reading the audio took too long.") from error
    if run.returncode != 0 or target.stat().st_size < SAMPLE_RATE // 5:
        raise AudioError("The server could not read any audio in this file.")
    pcm = np.memmap(target, dtype="<i2", mode="r")
    if len(pcm) > max_seconds * SAMPLE_RATE:
        raise AudioError(f"The audio is longer than the {max_seconds / 3600:g} hour limit.")
    return pcm


def to_float(pcm: np.ndarray) -> np.ndarray:
    return np.asarray(pcm, dtype=np.float32) / 32768.0
