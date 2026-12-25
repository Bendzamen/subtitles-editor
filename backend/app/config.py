from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    """Everything is set through environment variables (or the .env file in the project root)."""

    model_config = SettingsConfigDict(env_file=ROOT / ".env", extra="ignore", env_ignore_empty=True)

    # Speech-to-text
    stt_enabled: bool = True
    stt_device: str = "auto"  # auto | cuda | mps | cpu
    stt_models: str = "auto"  # comma-separated model ids to offer; auto = all of them
    # Models kept in memory at once. Default: 1 on a CPU, where they take twice the space (up to 9 GB), otherwise 2.
    stt_max_loaded: int | None = Field(None, ge=1)
    stt_idle_unload_seconds: int = 900
    stt_batch_size: int | None = None

    # Limits
    max_audio_mb: int = 300
    max_audio_hours: float = 6
    max_jobs_per_session: int = 3
    max_queue: int = 50
    jobs_per_minute: int = Field(5, ge=0)  # per network address and kind of job; 0 = no limit
    client_ip_header: str = "X-Real-IP"  # set by nginx; CF-Connecting-IP behind a Cloudflare tunnel
    job_ttl_seconds: int = 6 * 3600

    # Translation (any OpenAI-compatible server)
    openai_base_url: str | None = None
    openai_api_key: str | None = None
    openai_model: str = "gpt-4o-mini"
    translate_batch_size: int = Field(25, ge=1, le=100)  # subtitles per request

    # Web
    cookie_secure: bool = False
    allowed_origins: str = ""  # only needed when the frontend is on another origin
    data_dir: Path = Field(default=Path("/tmp/subtitle-studio"))

    @field_validator("stt_device")
    @classmethod
    def _known_device(cls, value: str) -> str:
        value = value.lower()
        if value not in {"auto", "cuda", "mps", "cpu"}:
            raise ValueError("STT_DEVICE must be auto, cuda, mps or cpu")
        return value

    @property
    def translation_enabled(self) -> bool:
        placeholder = {"sk-placeholder", "your-api-key"}
        return bool(self.openai_base_url and self.openai_api_key and self.openai_api_key not in placeholder)

    @property
    def origins(self) -> list[str]:
        return [o.strip() for o in self.allowed_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
