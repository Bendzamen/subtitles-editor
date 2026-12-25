import pytest

from app.stt.engines import merge_tokens
from app.stt.segment import CueStyle, break_lines, words_to_cues
from app.stt.types import Word


def spoken(text, start=0.0, per_word=0.3, gap=0.05):
    words, t = [], start
    for token in text.split():
        words.append(Word(token, t, t + per_word))
        t += per_word + gap
    return words


LONG = (
    "When the first settlers arrived in the valley, they found nothing but forest, and it took them "
    "almost thirty years to clear enough land to feed the families who had followed them there."
)


def check_invariants(cues, style):
    for cue in cues:
        assert cue["end"] > cue["start"]
        lines = cue["text"].split("\n")
        assert len(lines) <= style.max_lines, cue
        assert all(len(line) <= style.max_line_chars for line in lines), cue
    for a, b in zip(cues, cues[1:]):
        assert b["start"] >= a["end"], (a, b)


def test_long_sentence_is_split_into_legal_cues_without_losing_words():
    style = CueStyle()
    cues = words_to_cues(spoken(LONG), "en")
    check_invariants(cues, style)
    assert len(cues) >= 2
    assert " ".join(c["text"].replace("\n", " ") for c in cues) == LONG
    assert all(c["end"] - c["start"] <= style.max_duration + 0.5 for c in cues)


def test_each_sentence_gets_its_own_cue():
    cues = words_to_cues(spoken("This is the first sentence. And here comes the second one."), "en")
    assert [c["text"] for c in cues] == ["This is the first sentence.", "And here comes the second one."]


def test_pause_splits_and_cue_does_not_cover_the_silence():
    cues = words_to_cues(spoken("before the pause") + spoken("after the pause", start=10), "en")
    assert len(cues) == 2
    assert cues[0]["end"] < 3
    assert cues[1]["start"] == 10


def test_brief_sentences_are_joined():
    cues = words_to_cues(spoken("Yes. I know. Come with me now please."), "en")
    assert cues[0]["text"].startswith("Yes. I know.")


@pytest.mark.parametrize(
    "text",
    ["Stretneme sa 12. mája v Bratislave", "Prišiel aj napr. Peter a Jana", "I met Mr. Smith and J. Brown"],
)
def test_full_stop_inside_a_sentence_does_not_split(text):
    cues = words_to_cues(spoken(text), "sk")
    assert [c["text"].replace("\n", " ") for c in cues] == [text]


def test_number_at_the_end_of_a_sentence_still_splits_after_a_pause():
    words = spoken("It happened back in 1968.") + spoken("Nobody expected it at all.", start=2.3)
    assert len(words_to_cues(words, "en")) == 2


def test_short_cue_is_held_for_reading_but_not_into_the_next():
    alone = words_to_cues([Word("Stop!", 5.0, 5.2)], "en")[0]
    assert alone["end"] - alone["start"] >= 1.0
    bounded = words_to_cues([Word("Stop!", 5.0, 5.2)], "en", not_after=5.5)[0]
    assert bounded["end"] <= 5.5


def test_not_before_prevents_overlap_with_the_previous_batch():
    assert words_to_cues([Word("Hello", 1.0, 1.4)], "en", not_before=1.2)[0]["start"] == 1.2


def test_chinese_is_joined_without_spaces():
    words = [Word(c, i * 0.2, i * 0.2 + 0.2) for i, c in enumerate("今天天气很好。")]
    assert words_to_cues(words, "zh")[0]["text"] == "今天天气很好。"


def test_empty_input():
    assert words_to_cues([], "en") == []


def test_break_lines_prefers_punctuation_and_keeps_the_limit():
    out = break_lines("When the rain finally stopped, we walked back to the house", CueStyle())
    assert out == "When the rain finally stopped,\nwe walked back to the house"


def test_word_longer_than_a_line_survives():
    assert break_lines("x" * 60, CueStyle()) == "x" * 60


def test_merge_tokens_builds_words():
    tokens = [
        {"token": " Mad", "start": 0.0, "end": 0.1}, {"token": "agas", "start": 0.1, "end": 0.2},
        {"token": "kar", "start": 0.2, "end": 0.4}, {"token": ",", "start": 0.4, "end": 0.4},
        {"token": " je", "start": 0.5, "end": 0.6},
    ]  # fmt: skip
    assert merge_tokens(tokens) == [Word("Madagaskar,", 0.0, 0.4), Word("je", 0.5, 0.6)]


def test_numbers_keep_the_space_before_them():
    # Parakeet writes a number as a lone space followed by its digits.
    tokens = [" by", " ", "2", "5", " to", " ", "3", "0", "%", ".", " y", "ears"]
    words = merge_tokens([{"token": t, "start": i, "end": i + 1} for i, t in enumerate(tokens)])
    assert [w.text for w in words] == ["by", "25", "to", "30%.", "years"]
    assert (words[1].start, words[1].end) == (2, 4)
    assert merge_tokens([{"token": " ", "start": 0, "end": 1}]) == []
