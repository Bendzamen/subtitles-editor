import numpy as np

from app.stt.engines import token_times, trim_stretched
from app.stt.types import Word


def test_token_times_follow_the_attention_diagonal():
    truth = [0, 20, 50, 60, 95]
    attention = np.random.default_rng(0).random((4, len(truth), 120)) * 0.05
    for i, start in enumerate(truth):
        attention[:, i, start : (truth + [120])[i + 1]] += 1.0
    assert np.allclose(token_times(attention), truth, atol=3)


def test_token_times_never_go_backwards():
    times = token_times(np.random.default_rng(1).random((2, 30, 200)))
    assert (np.diff(times) >= 0).all() and times[-1] < 200


def test_words_stretched_over_a_pause_are_trimmed():
    words = [Word("One", 0.0, 0.3), Word("two.", 0.3, 0.6), Word("Three", 0.6, 4.0), Word("four", 4.0, 4.3)]
    assert trim_stretched(words)[2].start > 3.0
