"""Download the enabled speech models ahead of time, so the first transcription does not wait for them.

    python scripts/download_models.py                  # everything STT_MODELS enables
    python scripts/download_models.py parakeet-ultra   # only this one
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import Settings
from app.stt.catalog import enabled_models
from app.stt.engines import fetch_weights

for model in enabled_models(",".join(sys.argv[1:]) or Settings().stt_models).values():
    print(f"{model.label} ({model.download_gb} GB) ...", flush=True)
    print("  ready in", fetch_weights(model.repo, model.revision))
