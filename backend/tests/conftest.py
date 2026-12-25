import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


@pytest.fixture
def settings_env(monkeypatch, tmp_path):
    """Isolated settings: never reads the developer's .env, so no test can reach a real server."""
    from app import config

    monkeypatch.setitem(config.Settings.model_config, "env_file", None)
    for name in ("OPENAI_BASE_URL", "OPENAI_API_KEY", "OPENAI_MODEL", "STT_ENABLED", "STT_DEVICE", "STT_MODELS"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("JOBS_PER_MINUTE", "0")  # all tests come from one address; test_ratelimit.py covers this
    config.get_settings.cache_clear()
    yield monkeypatch
    config.get_settings.cache_clear()


@pytest.fixture
def wav_bytes():
    import io
    import wave

    def make(seconds=1.0, rate=16000):
        t = np.arange(int(seconds * rate)) / rate
        pcm = (np.sin(2 * np.pi * 220 * t) * 9000).astype("<i2")
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(rate)
            w.writeframes(pcm.tobytes())
        return buffer.getvalue()

    return make
