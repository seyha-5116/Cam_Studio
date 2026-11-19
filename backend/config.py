"""Runtime configuration for KhmerDub.

Demo content is only ever enabled explicitly with ``DEMO=1``. Production code
paths must fail loudly (with a Khmer message) when a required tool/model is
missing instead of silently substituting sample data.
"""
from __future__ import annotations

import os
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
PROJECTS_DIR = DATA_DIR / "projects"
TEMP_DIR = Path(
    os.getenv("KHMERDUB_TEMP_DIR") or (Path(tempfile.gettempdir()) / "khmerdub")
).expanduser()

DEMO_ENABLED = os.getenv("DEMO", "").strip() in {"1", "true", "yes", "on"}

# Uploaded/downloaded source size limit (MB). 0 disables the check.
MAX_SOURCE_MB = int(os.getenv("MAX_SOURCE_MB", "4096"))

# STT defaults (overridable from settings).
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "small")
WHISPER_DEVICE = os.getenv("WHISPER_DEVICE", "auto")
WHISPER_COMPUTE = os.getenv("WHISPER_COMPUTE", "int8")

CHUNK_SECONDS = int(os.getenv("CHUNK_SECONDS", "300"))
CHUNK_OVERLAP = float(os.getenv("CHUNK_OVERLAP", "5"))

# Keep translation, refinement, verification, and their estimates in sync.
LLM_BATCH_SIZE = 30
# Keep independent translation/refinement batches in flight together. The LLM
# provider token bucket still enforces the user's configured RPM and burst.
LLM_BATCH_CONCURRENCY = max(1, min(4, int(os.getenv("LLM_BATCH_CONCURRENCY", "3"))))

# Back-translation verification via the configured LLM.
VERIFY_LLM = os.getenv("VERIFY_LLM", "1").strip() in {"1", "true", "yes", "on"}
REQUIRE_COVERAGE = os.getenv("REQUIRE_COVERAGE", "1").strip() in {"1", "true", "yes", "on"}

FFMPEG_BIN = os.getenv("FFMPEG_BIN", "")
FFPROBE_BIN = os.getenv("FFPROBE_BIN", "")


def temp_dir(settings: dict | None = None) -> Path:
    """Return the configured processing workspace, independent of the DB drive."""
    configured = (settings or {}).get("temp_dir") or os.getenv("KHMERDUB_TEMP_DIR")
    path = Path(configured).expanduser() if configured else TEMP_DIR
    return Path(os.path.expandvars(str(path))).resolve()
