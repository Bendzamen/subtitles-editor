"""Turn timed words into readable subtitle cues.

The limits follow common broadcast guidance: 42 characters a line, two lines, roughly 17-20 characters a
second, and no cue shorter than about a second or longer than seven.
"""

from __future__ import annotations

from dataclasses import dataclass

from .types import Word

SENTENCE_END = (".", "!", "?", "…", "。", "！", "？", "؟", "।")
CLAUSE_END = (",", ";", ":", "–", "—", "،", "、", "，", "；")
CLOSERS = "\"'”’»)]"
# Abbreviations that are usually followed by a capitalised name, so the full stop does not end anything.
ABBREVIATIONS = frozenset(
    "mr mrs ms dr prof st sr jr vs mt gen col capt lt sgt rev hon fig "  # English
    "napr resp tzv tzn ing mgr bc phdr mudr judr rndr doc p sv č str ul nám "  # Slovak, Czech
    "např tj hr fr dipl bzw ca nr z.b d.h m mme mlle sig dott av ul św np".split()
)
# Languages written without spaces between words.
NO_SPACE = {"zh", "ja", "th", "lo", "my", "km", "yue"}


@dataclass(frozen=True)
class CueStyle:
    max_line_chars: int = 42
    max_lines: int = 2
    max_duration: float = 7.0
    min_duration: float = 1.0
    max_cps: float = 20.0
    gap_split: float = 0.6  # a pause this long always starts a new cue
    min_gap: float = 0.08  # two frames at 25 fps between neighbouring cues
    tail: float = 0.25  # let a cue linger after the last word when there is room

    @property
    def max_chars(self) -> int:
        return self.max_line_chars * self.max_lines

    @classmethod
    def for_language(cls, language: str | None, **overrides) -> CueStyle:
        if language in {"zh", "ja", "ko", "yue"}:
            overrides = {"max_line_chars": 18, "max_cps": 12.0, **overrides}
        return cls(**overrides)


def join_words(words: list[Word], language: str | None = None) -> str:
    return ("" if language in NO_SPACE else " ").join(w.text for w in words)


def _ends(word: Word, marks: tuple[str, ...]) -> bool:
    return word.text.rstrip(CLOSERS).endswith(marks)


def _is_sentence_end(words: list[Word], i: int) -> bool:
    """A full stop counts only if it is not an ordinal ("12. mája"), an initial or an abbreviation."""
    word = words[i]
    if not _ends(word, SENTENCE_END):
        return False
    bare = word.text.rstrip(CLOSERS)
    if not bare.endswith(".") or bare.endswith("...") or i + 1 == len(words):
        return True
    following = words[i + 1]
    if following.text[:1].islower():
        return False
    stem = bare[:-1].lstrip("\"'„“‘(").lower()
    ambiguous = stem.isdigit() or stem in ABBREVIATIONS or (len(stem) == 1 and stem.isalpha())
    # Speakers pause after a real sentence, but not between "Mr." and "Smith".
    return not (ambiguous and following.start - word.end < 0.35)


def _fits(words: list[Word], style: CueStyle, language: str | None) -> bool:
    text = join_words(words, language)
    if len(text) > style.max_chars or words[-1].end - words[0].start > style.max_duration:
        return False
    return len(break_lines(text, style, language).split("\n")) <= style.max_lines


def _best_split(words: list[Word], style: CueStyle, language: str | None) -> int:
    """Index at which to cut an over-long run: prefer punctuation, then pauses, then the middle."""
    total = len(join_words(words, language))
    best, best_score = 1, float("-inf")
    used = 0
    for i in range(1, len(words)):
        used += len(words[i - 1].text) + 1
        balance = 1 - abs(used / total - 0.5) * 2  # 1 in the middle, 0 at the ends
        score = balance * 1.5 + min(words[i].start - words[i - 1].end, 0.6) * 2
        if _ends(words[i - 1], CLAUSE_END):
            score += 0.9
        if len(words[i - 1].text) <= 2:  # do not strand "a", "v", "to" at the end of a cue
            score -= 0.4
        if score > best_score:
            best, best_score = i, score
    return best


def _split_run(words: list[Word], style: CueStyle, language: str | None) -> list[list[Word]]:
    if len(words) <= 1 or _fits(words, style, language):
        return [words]
    i = _best_split(words, style, language)
    return _split_run(words[:i], style, language) + _split_run(words[i:], style, language)


def break_lines(text: str, style: CueStyle, language: str | None = None) -> str:
    """Wrap onto balanced lines, breaking after punctuation when that keeps both lines legal."""
    text = " ".join(text.split())
    limit = style.max_line_chars
    if len(text) <= limit:
        return text
    if language in NO_SPACE:
        return "\n".join(text[i : i + limit] for i in range(0, len(text), limit))
    tokens = text.split(" ")
    best, best_score = None, float("inf")
    for i in range(1, len(tokens)):
        a, b = " ".join(tokens[:i]), " ".join(tokens[i:])
        if len(a) > limit or len(b) > limit:
            continue
        score = abs(len(a) - len(b))
        if a.endswith(CLAUSE_END + SENTENCE_END):
            score -= 12
        if len(tokens[i - 1]) <= 2:
            score += 8
        if score < best_score:
            best, best_score = f"{a}\n{b}", score
    if best:
        return best
    lines, line = [], ""
    for token in tokens:
        if line and len(line) + 1 + len(token) > limit:
            lines.append(line)
            line = token
        else:
            line = f"{line} {token}".strip()
    return "\n".join([*lines, line])


def words_to_cues(
    words: list[Word],
    language: str | None = None,
    style: CueStyle | None = None,
    not_before: float = 0.0,
    not_after: float | None = None,
) -> list[dict]:
    """Build cues from words that are in time order.

    `not_before` and `not_after` bound the cues so that chunks processed one at a time never overlap.
    """
    style = style or CueStyle.for_language(language)
    if not words:
        return []

    runs, current = [], []
    for i, word in enumerate(words):
        if current and word.start - current[-1].end >= style.gap_split:
            runs.append(current)
            current = []
        current.append(word)
        if _is_sentence_end(words, i):
            runs.append(current)
            current = []
    if current:
        runs.append(current)

    # Short neighbours ("Yes." "I know.") read better together than as two flashes.
    merged: list[list[Word]] = []
    for run in runs:
        if merged:
            previous = merged[-1]
            brief = (
                previous[-1].end - previous[0].start < style.min_duration
                or run[-1].end - run[0].start < style.min_duration
            )
            close = run[0].start - previous[-1].end < style.gap_split
            if brief and close and _fits(previous + run, style, language):
                merged[-1] = previous + run
                continue
        merged.append(run)

    groups = [g for run in merged for g in _split_run(run, style, language)]

    cues = []
    for i, group in enumerate(groups):
        text = join_words(group, language)
        floor = cues[-1]["end"] + style.min_gap if cues else not_before
        start = max(group[0].start, floor)
        ceiling = groups[i + 1][0].start - style.min_gap if i + 1 < len(groups) else not_after
        # Hold the cue long enough to be read, but never into the next one.
        wanted = max(group[-1].end + style.tail, start + style.min_duration, start + len(text) / style.max_cps)
        end = min(wanted, ceiling) if ceiling is not None else wanted
        end = max(end, min(group[-1].end, end if ceiling is None else ceiling), start + 0.1)
        cues.append(
            {"start": round(start, 3), "end": round(end, 3), "text": break_lines(text, style, language)}
        )
    return cues
