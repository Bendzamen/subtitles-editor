import json
import time

import pytest
from fastapi.testclient import TestClient

from app.stt.catalog import MODELS
from app.stt.device import DeviceInfo


class FakeStt:
    """Stands in for the models, so these tests cover the server and not the weights."""

    enabled, reason, models = True, None, MODELS
    device = DeviceInfo("cpu", "CPU")

    def __init__(self, *_):
        self.seconds = None

    def describe(self):
        return {"enabled": True}

    def unload_idle(self):
        pass

    def transcribe(self, pcm, language, model, emit, check_cancelled):
        self.seconds = len(pcm) / 16000
        emit("cues", cues=[{"start": 0, "end": 1, "text": "ľščťžýáíé"}])


@pytest.fixture
def server(settings_env):
    from app import main

    settings_env.setattr(main, "SttService", FakeStt)
    settings_env.setenv("MAX_AUDIO_MB", "1")
    main.get_settings.cache_clear()
    with TestClient(main.app) as client:
        yield main.app, client


def upload(client, content, **form):
    return client.post("/api/transcriptions", files={"audio": ("a.ogg", content)}, data=form)


def events(client, job_id, **kwargs):
    text = client.get(f"/api/jobs/{job_id}/events", **kwargs).text
    return [json.loads(line[6:]) for line in text.splitlines() if line.startswith("data: ")]


def test_transcription_round_trip(server, wav_bytes):
    app, client = server
    job = upload(client, wav_bytes(1.5), language="sk")
    assert job.status_code == 202
    seen = events(client, job.json()["id"])
    assert [e["type"] for e in seen] == ["stage", "cues", "done"]
    assert seen[1]["cues"][0]["text"] == "ľščťžýáíé"
    assert app.state.stt.seconds == pytest.approx(1.5, abs=0.05)


def test_audio_is_deleted_after_the_job(server, wav_bytes, settings_env):
    from app.config import get_settings

    _, client = server
    events(client, upload(client, wav_bytes()).json()["id"])
    time.sleep(0.05)
    assert list(get_settings().data_dir.glob("job-*")) == []


def test_sessions_are_isolated(server, wav_bytes):
    app, anna = server
    job_id = upload(anna, wav_bytes()).json()["id"]
    boris = TestClient(app)  # a second browser: same server, its own cookie jar
    assert boris.get(f"/api/jobs/{job_id}/events").status_code == 404
    assert boris.delete(f"/api/jobs/{job_id}").status_code == 404
    assert boris.get("/api/status").json()["jobs"] == []
    assert anna.get(f"/api/jobs/{job_id}/events").status_code == 200


def test_cookie_is_protected_and_stable(server):
    _, client = server
    header = client.get("/api/status").headers["set-cookie"].lower()
    assert "httponly" in header and "samesite=lax" in header
    assert "set-cookie" not in client.get("/api/status").headers


def test_forged_cookie_is_replaced(server):
    app, _ = server
    client = TestClient(app, cookies={"subtitle_session": "x"})
    assert "set-cookie" in client.get("/api/status").headers


def test_upload_problems_are_explained(server, wav_bytes):
    _, client = server
    assert upload(client, b"").status_code == 422
    assert upload(client, wav_bytes(40)).status_code == 413
    assert upload(client, wav_bytes(), language="xx").status_code == 422
    assert upload(client, wav_bytes(), model="nope").status_code == 422
    assert upload(client, wav_bytes(), model="cohere-transcribe-2", language="sk").status_code == 422
    not_audio = events(client, upload(client, b"hello" * 100).json()["id"])
    assert not_audio[-1]["type"] == "error" and "audio" in not_audio[-1]["message"]


def test_playlist_upload_cannot_read_server_files(server, tmp_path, wav_bytes):
    _, client = server
    secret = tmp_path / "secret.wav"
    secret.write_bytes(wav_bytes())
    for playlist in (
        f"#EXTM3U\n#EXTINF:1,\nfile://{secret}\n#EXT-X-ENDLIST\n",
        f"ffconcat version 1.0\nfile '{secret}'\n",
    ):
        assert events(client, upload(client, playlist.encode()).json()["id"])[-1]["type"] == "error"


def test_stt_can_be_turned_off(settings_env, wav_bytes):
    from app import main

    settings_env.setenv("STT_ENABLED", "false")
    main.get_settings.cache_clear()
    with TestClient(main.app) as client:
        status = client.get("/api/status").json()
        assert status["stt"]["enabled"] is False and "turned off" in status["stt"]["reason"]
        assert upload(client, wav_bytes()).status_code == 503


def test_translation_is_off_without_a_server(server):
    _, client = server
    assert client.get("/api/status").json()["translation"]["enabled"] is False
    assert client.post("/api/translations", json={"texts": ["a"], "target": "Slovak"}).status_code == 503
