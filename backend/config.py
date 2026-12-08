"""Runtime configuration for CamDub Studio.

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
def _default_whisper_model() -> str:
    """Hardware-aware Whisper default: "small" on CPU, "large-v3-turbo" on GPU.

    Mirrors the recommend_whisper() VRAM tiers in utils/estimate.py (>=6 GiB
    is the tier that comfortably fits a large model); large-v3-turbo is
    smaller/faster than large-v3, so the >=6 GiB tier applies to it. Uses
    nvidia-smi only (no torch import at config load); any failure -> "small".
    """
    try:
        import subprocess

        proc = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=2,
        )
        vram_mb = float((proc.stdout or "").strip().splitlines()[0])
        if vram_mb >= 6 * 1024:
            return "large-v3-turbo"
    except Exception:
        pass
    return "small"


WHISPER_MODEL = os.getenv("WHISPER_MODEL", "") or _default_whisper_model()
WHISPER_DEVICE = os.getenv("WHISPER_DEVICE", "auto")
# "auto" resolves per device in providers/stt.py: float16 on CUDA, int8 on CPU.
WHISPER_COMPUTE = os.getenv("WHISPER_COMPUTE", "auto")
# Per-chunk inference timeout (seconds) for one STT chunk in pipeline/stt.py.
STT_TIMEOUT_SECONDS = int(os.getenv("STT_TIMEOUT_SECONDS", "1800"))

# P7: processing chunks are 5-10 minute segments with a small overlap
# (settings chunk_seconds / chunk_overlap override these env defaults).
CHUNK_SECONDS = int(os.getenv("CHUNK_SECONDS", "300"))
CHUNK_OVERLAP = float(os.getenv("CHUNK_OVERLAP", "5"))

# Keep translation, refinement, verification, and their estimates in sync.
LLM_BATCH_SIZE = 30
# Max LLM batch requests in flight at once (translate/refine/verify). The LLM
# provider token bucket still enforces the user's configured RPM and burst.
# Env LLM_CONCURRENCY wins; LLM_BATCH_CONCURRENCY is the legacy name.
LLM_CONCURRENCY = max(
    1,
    min(
        8,
        int(
            os.getenv("LLM_CONCURRENCY")
            or os.getenv("LLM_BATCH_CONCURRENCY", "4")
        ),
    ),
)
LLM_BATCH_CONCURRENCY = LLM_CONCURRENCY

# Max Edge TTS segments synthesised concurrently. Edge rate-limits may force
# this back down (e.g. to 4) — lower it via env, do not hardcode in tts.py.
TTS_CONCURRENCY = max(1, min(16, int(os.getenv("TTS_CONCURRENCY", "8"))))
# Completed TTS segments are checkpointed to SQLite in batches of this size
# (flushed early on quota/cancel/stage end) instead of one write per segment.
TTS_DB_BATCH_SIZE = max(1, int(os.getenv("TTS_DB_BATCH_SIZE", "8")))
# Per-segment deadline (seconds) for one TTS segment in pipeline/tts.py:
# covers Edge retries + local normalisation. Was a hardcoded 120s; on a
# slow connection the 20s per-call Edge timeout (below) already ate most
# of it, so segments failed before a retry could succeed.
TTS_SEGMENT_TIMEOUT_SECONDS = max(60, int(os.getenv("TTS_SEGMENT_TIMEOUT_SECONDS", "300")))
# Per-call deadline (seconds) for a single Edge TTS network call in
# providers/tts_edge.py. Was a hardcoded 20s — far too short on a slow
# connection, so every segment burned its 120s budget on 4-5 futile
# 20s attempts. 60s gives a slow call time to finish; the per-segment
# deadline above still caps the whole segment.
TTS_EDGE_CALL_TIMEOUT_SECONDS = max(20, int(os.getenv("TTS_EDGE_CALL_TIMEOUT_SECONDS", "60")))
# Timeouts in one TTS run before the effective Edge concurrency is halved
# (see pipeline/tts.py _AdaptiveGate). Halving repeats as timeouts keep
# coming, down to 1 parallel call.
TTS_TIMEOUTS_BEFORE_SLOWDOWN = max(1, int(os.getenv("TTS_TIMEOUTS_BEFORE_SLOWDOWN", "5")))

# Timing-stage ffprobe concurrency (one probe per unmeasured clip).
TIMING_CONCURRENCY = max(1, min(16, int(os.getenv("TIMING_CONCURRENCY", "8"))))

# Ingest fast-path: when a trusted duration is already known (URL preview
# metadata or a previous probe stored on the project) and the source file is
# already local, skip the ffprobe subprocess and use the known duration.
INGEST_FAST_PATH = os.getenv("INGEST_FAST_PATH", "1").strip() in {"1", "true", "yes", "on"}

# Render video encoder: "auto" uses h264_nvenc when an NVIDIA GPU + nvenc
# build are detected, else libx264 -preset veryfast; "nvenc" forces NVENC
# (falls back to libx264 if unavailable); "off" always uses libx264.
RENDER_HWACCEL = os.getenv("RENDER_HWACCEL", "auto").strip().lower() or "auto"

# Per-stage soft timeout (seconds) for the jobs.py watchdog: only logs a
# warning while a stage is still running past this age, never kills it.
STAGE_SOFT_TIMEOUT_SECONDS = max(60, int(os.getenv("STAGE_SOFT_TIMEOUT_SECONDS", "1800")))
# YouTube download watchdog for Ingest: a URL download that makes no
# progress for this long is failed with a clear Khmer error instead of
# sitting at 2% forever (yt-dlp bot-check / throttling). Env-overridable.
DOWNLOAD_TIMEOUT_SECONDS = max(60, int(os.getenv("DOWNLOAD_TIMEOUT_SECONDS", "1800")))
# P10: a long video (2h+) on a slow connection can legitimately go quiet
# for a while (retrying fragments, throttled). Never fail a download for
# no-progress sooner than this floor, however the env value is set.
DOWNLOAD_NO_PROGRESS_FLOOR_SECONDS = 3600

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
