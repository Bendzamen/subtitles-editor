FROM python:3.12-slim

# What to install for speech-to-text: cuda (NVIDIA), cpu, or none (editing and translation only).
ARG STT=cpu

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HOME=/models

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /srv
COPY requirements.txt requirements-stt.txt ./
# On Linux, PyPI's torch is the CUDA build. The CPU build is far smaller and comes from PyTorch's own index.
RUN set -eu; \
    case "$STT" in \
      cuda) pip install --no-cache-dir -r requirements-stt.txt ;; \
      cpu)  pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu \
              $(grep -E '^torch(audio)?==' requirements-stt.txt); \
            pip install --no-cache-dir -r requirements-stt.txt ;; \
      none) pip install --no-cache-dir -r requirements.txt ;; \
      *)    echo "STT must be cuda, cpu or none" >&2; exit 1 ;; \
    esac

COPY app ./app
COPY scripts/download_models.py ./scripts/

RUN useradd --create-home app && mkdir -p /models && chown app /models
USER app
VOLUME /models
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
    CMD ["python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/health', timeout=4)"]

# One worker on purpose: jobs and loaded models live in this process.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
