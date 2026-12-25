from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class Word:
    text: str
    start: float
    end: float


@dataclass
class ChunkResult:
    words: list[Word] = field(default_factory=list)
    language: str | None = None
