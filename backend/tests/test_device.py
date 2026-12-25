"""Device selection for hardware this machine may not have, with torch's probes replaced."""

from types import SimpleNamespace

import pytest

torch = pytest.importorskip("torch")

from app.stt.device import DeviceInfo, detect_device, pick_dtype  # noqa: E402


def hardware(monkeypatch, cuda=False, mps=False, bf16=True):
    monkeypatch.setattr(torch.cuda, "is_available", lambda: cuda)
    monkeypatch.setattr(torch.cuda, "is_bf16_supported", lambda: bf16)
    monkeypatch.setattr(
        torch.cuda, "get_device_properties", lambda _: SimpleNamespace(name="RTX 4090", total_memory=25.4e9)
    )
    monkeypatch.setattr(torch.backends.mps, "is_available", lambda: mps)


@pytest.mark.parametrize(
    ("cuda", "mps", "expected"), [(True, True, "cuda"), (False, True, "mps"), (False, False, "cpu")]
)
def test_auto_prefers_the_fastest_device(monkeypatch, cuda, mps, expected):
    hardware(monkeypatch, cuda, mps)
    assert detect_device("auto").type == expected


def test_explicit_device_that_is_missing_is_an_error(monkeypatch):
    hardware(monkeypatch)
    with pytest.raises(RuntimeError, match="CUDA"):
        detect_device("cuda")
    with pytest.raises(RuntimeError, match="MPS"):
        detect_device("mps")


def test_dtype_follows_the_device(monkeypatch):
    hardware(monkeypatch, cuda=True)
    assert pick_dtype(detect_device("cuda")) is torch.bfloat16
    hardware(monkeypatch, cuda=True, bf16=False)
    assert pick_dtype(detect_device("cuda")) is torch.float16
    assert pick_dtype(detect_device("cpu")) is torch.float32


def test_automatic_language_is_offered_only_with_a_model_that_can_detect_it(monkeypatch):
    from app.config import Settings
    from app.stt import service

    monkeypatch.setattr(service, "stt_dependencies_installed", lambda: True)
    for models, expected in (("parakeet-ultra", False), ("auto", True), ("whisper-large-v3-turbo", True)):
        stt = service.SttService(Settings(_env_file=None, stt_device="cpu", stt_models=models, stt_max_loaded=2))
        assert stt.describe()["can_detect_language"] is expected


def test_a_cpu_that_cannot_run_an_lstm_through_onednn_gets_it_turned_off(monkeypatch):
    import torch

    from app.stt.engines import use_working_lstm

    monkeypatch.setattr(torch.backends.mkldnn, "enabled", torch.backends.mkldnn.enabled)
    use_working_lstm()
    with torch.inference_mode():  # whatever this machine is, it works afterwards
        torch.nn.LSTM(16, 16, batch_first=True)(torch.zeros(1, 1, 16))


class SmallCard:
    """An engine on a card that can hold only two chunks."""

    def __init__(self, room=2):
        self.room, self.calls = room, []

    def transcribe(self, audio, language):
        import torch

        self.calls.append(len(audio))
        if len(audio) > self.room:
            raise torch.OutOfMemoryError("CUDA out of memory. Tried to allocate 2.00 GiB")
        return [f"r{a}" for a in audio]


def bare_service():
    from app.config import Settings
    from app.stt.device import DeviceInfo
    from app.stt.service import SttService

    stt = SttService(Settings(_env_file=None, stt_enabled=False, stt_max_loaded=2))
    stt.device = DeviceInfo("cpu", "test")
    return stt


def test_a_batch_that_does_not_fit_is_split_and_keeps_its_order():
    engine = SmallCard()
    assert bare_service()._run(engine, list(range(7)), "en") == [f"r{i}" for i in range(7)]
    assert max(engine.calls[1:]) < 7


def test_a_card_too_small_for_one_chunk_is_explained_and_other_errors_are_not_hidden():
    from app.jobs import UserError

    with pytest.raises(UserError, match="too little free memory"):
        bare_service()._run(SmallCard(room=0), [1, 2], "en")

    class Broken:
        def transcribe(self, audio, language):
            raise RuntimeError("shape mismatch")

    with pytest.raises(RuntimeError, match="shape mismatch"):
        bare_service()._run(Broken(), [1, 2], "en")


def test_a_model_that_does_not_fit_next_to_another_replaces_it(monkeypatch):
    import torch

    from app.stt import service
    from app.stt.catalog import MODELS

    stt, attempts = bare_service(), []

    class Engine:
        def __init__(self, *args):
            self.model = None

        def load(self):
            attempts.append(len(stt._engines))
            if stt._engines:
                raise torch.OutOfMemoryError("CUDA out of memory")

    monkeypatch.setattr(service, "FAMILIES", dict.fromkeys(("cohere", "parakeet", "whisper"), Engine))
    monkeypatch.setattr(service, "is_downloaded", lambda *a: True)
    first, second = list(MODELS.values())[:2]
    stt._engine(first, lambda *a: None)
    stt._engine(second, lambda *a: None)
    assert attempts == [0, 1, 0]
    assert list(stt._engines) == [second.id]


@pytest.mark.parametrize(("device", "setting", "expected"), [("cpu", None, 1), ("cuda", None, 2), ("cpu", 3, 3)])
def test_models_kept_in_memory(settings_env, device, setting, expected):
    from app.config import Settings
    from app.stt.service import SttService

    stt = SttService(Settings(_env_file=None, stt_enabled=False, stt_max_loaded=setting))
    stt.device = DeviceInfo(device, device)
    assert stt.max_loaded == expected
