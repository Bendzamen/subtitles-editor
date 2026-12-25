#!/usr/bin/env bash
# Runs everything directly on this machine, which is the only way to use the Apple GPU. Also works with CUDA or a CPU.
# The first run installs the dependencies. Open http://localhost:5180, stop with Ctrl+C.
set -euo pipefail
cd "$(dirname "$0")/.."

command -v ffmpeg >/dev/null || { echo "ffmpeg is missing (on a Mac: brew install ffmpeg)"; exit 1; }
if [ ! -x backend/.venv/bin/python ]; then
  if command -v uv >/dev/null; then
    uv venv --python 3.12 backend/.venv
    uv pip install --python backend/.venv/bin/python -r backend/requirements-dev.txt
  else
    python3.12 -m venv backend/.venv
    backend/.venv/bin/python -m pip install -r backend/requirements-dev.txt
  fi
fi
[ -d frontend/node_modules ] || npm --prefix frontend ci

trap 'kill 0' EXIT
backend/.venv/bin/python -m uvicorn app.main:app --app-dir backend --port 8010 &
npm --prefix frontend run dev &
wait
