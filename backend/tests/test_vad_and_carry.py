import numpy as np

from app.stt import service
from app.stt.service import iter_speech, split_finished
from app.stt.types import Word
from app.stt.vad import Span, fit_to_speech, pack_spans


def test_pack_joins_neighbours_up_to_the_limit():
    chunks = pack_spans([Span(0, 10), Span(10.5, 20), Span(20.5, 35), Span(60, 61)])
    assert chunks == [Span(0, 20), Span(20.5, 35), Span(60, 61)]
    assert all(c.duration <= 28 for c in chunks)


def test_speech_on_a_window_edge_is_rescanned_whole(monkeypatch):
    speech = [(5, 20), (55, 65), (90, 95)]  # the middle one crosses the 60 s window edge
    pcm = np.arange(100 * 16000, dtype=np.int64)  # each sample holds its own position
    monkeypatch.setattr(service, "_slice", lambda p, s: p[int(s.start * 16000) : int(s.end * 16000)])

    def fake(audio):
        a, b = audio[0] / 16000, (audio[-1] + 1) / 16000
        return [Span(max(s, a) - a, min(e, b) - a) for s, e in speech if s < b and e > a]

    monkeypatch.setattr(service, "detect_speech", fake)
    found = [c for chunks, *_ in iter_speech(pcm, lambda: None, window=60) for c in chunks]
    assert [(round(c.start), round(c.end)) for c in found] == speech


def test_unfinished_sentence_is_held_back():
    words = [Word("Done.", 0, 1), Word("Not", 1, 2), Word("yet", 2, 3)]
    ready, tail = split_finished(words)
    assert [w.text for w in ready] == ["Done."]
    assert [w.text for w in tail] == ["Not", "yet"]


def test_long_unpunctuated_tail_is_released():
    words = [Word("w", i, i + 1) for i in range(20)]
    assert split_finished(words) == (words, [])


def fitted(start, end):
    [w] = fit_to_speech([Word("w", start, end)], [Span(1, 5), Span(6, 9)])
    return w.start, w.end


def test_words_do_not_reach_into_a_pause():
    assert fitted(5.2, 6.6) == (6, 6.6)  # starts in the pause, as Whisper does after a sentence
    assert fitted(4.95, 6.6) == (6, 6.6)  # same, but still touching the speech before
    assert fitted(4.4, 5.8) == (4.4, 5)  # lingers after the last word
    assert fitted(4.4, 6.1) == (4.4, 5)
    assert fitted(2, 3) == (2, 3)


def test_a_word_spoken_across_a_short_break_stays_whole():
    assert fitted(4.0, 7.0) == (4.0, 7.0)


def test_a_word_the_detector_missed_keeps_its_own_times():
    assert fitted(5.2, 5.6) == (5.2, 5.6)
    assert fitted(0.1, 0.5) == (0.1, 0.5)
    assert fit_to_speech([Word("w", 1, 2)], []) == [Word("w", 1, 2)]
