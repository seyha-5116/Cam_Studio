"""CamDub Studio API - FastAPI application."""
from __future__ import annotations

import asyncio
import base64
import bisect
import json
import logging
import math
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import wave
import zipfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import quote
from uuid import uuid4

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse, StreamingResponse
from pydantic import BaseModel

import config
import db
import jobs
import router
from pipeline.base import exports_dir, preview_dir, project_dir, style_text
from pipeline import diarize as diarize_pipeline
from pipeline.copyright import assess_copyright_risk
from pipeline.verify import (
    FOREIGN_SCRIPT_RE,
    TRANSLATION_FLAG_KINDS,
    coverage_of,
    refresh_basic_flags,
    review_flagged_segments,
    translation_issue_count,
    valid_khmer,
)
from providers import media, stt as stt_provider
from providers import llm as llm_provider
from providers import provider_registry
from providers.llm_errors import LLMError
from utils import job_logs
from pipeline.demo_data import (
    LANGUAGES,
    PRESETS,
    REFINE_MODES,
    STYLE_PRESETS,
    STAGES,
    VOICES,
)
from pipeline.tts import (
    MAX_STRETCH,
    PRESET_PARAMS,
    _clip_has_voice,
    _safe_tts_error,
    _slot_duration,
    _voice_for_speaker,
    run as run_tts_stage,
    synthesize_one,
)
from providers import tts_edge
from providers.tts_edge import TTSRateLimitError, TTSError
from providers import llm as llm_provider
from utils.audio import make_demo_tone, write_srt, write_vtt
from utils.estimate import estimate as build_estimate
from utils.estimate import hardware, language_vote, recommend_whisper
from utils.title import clean_title
from utils.storage import (
    APP_FOLDER,
    GIB,
    MIN_FREE_GB,
    estimate_workspace_bytes,
    ensure_writable_directory,
    list_storage_drives,
    storage_root_for_drive,
    storage_snapshot,
)

LOGGER = logging.getLogger(__name__)
PROJECT_ID_RE = re.compile(r"^prj_[a-z0-9]{10}$")
_CLEANUP_TASK: asyncio.Task | None = None
_ACTIVE_DOWNLOADS: dict[str, int] = {}
_ACTIVE_EXPORTS: set[str] = set()
_EXPORT_JOBS: dict[str, dict[str, Any]] = {}
_EXPORT_LOCK = threading.Lock()
RENDER_AUDIO_RATE = 44100
RENDER_CHUNK_SECONDS = 60

PREVIEW_TEXT = "សួស្តី! នេះជាការសាកល្បងសំឡេងខ្មែរសម្រាប់តួអង្គរបស់អ្នក។"


async def _event_loop_monitor() -> None:
    loop = asyncio.get_running_loop()
    expected = loop.time() + 0.25
    while True:
        await asyncio.sleep(0.25)
        now = loop.time()
        lag = now - expected
        if lag > 1:
            LOGGER.warning("Event loop delayed by %.2fs", lag)
        expected = now + 0.25


@asynccontextmanager
async def lifespan(_app: FastAPI):
    jobs.set_event_loop()
    db.init_db()
    # v3.0: Starlette spools large uploads to tempfile.tempdir, which on
    # Windows is C:\\Users\\<user>\\AppData\\Local\\Temp -- John's C: has
    # 4.7 GB free, so uploading a movie filled C: and died mid-upload
    # ("error port 8000") before the file ever reached D:\\CamDubTemp.
    # Spool uploads inside the configured temp folder instead.
    try:
        spool_dir = config.temp_dir(db.get_settings()) / "upload-tmp"
        spool_dir.mkdir(parents=True, exist_ok=True)
        tempfile.tempdir = str(spool_dir)
    except Exception:
        LOGGER.warning("Could not move upload spool dir to temp folder", exc_info=True)
    # P9: migrate any stored legacy Gemini model on startup, before any
    # job or test can read it (code defaults alone never fix SQLite).
    try:
        db.migrate_stored_models()
    except Exception:
        LOGGER.warning("Stored model migration failed at startup", exc_info=True)
    jobs.resume_interrupted()
    # Job router (Phase 1): recover the persistent queue after a restart
    # (stale 'running' rows back to 'queued', queued/processing projects
    # enqueued for the dispatcher), then start the background dispatcher.
    # A router failure must NEVER break backend startup: log and continue.
    try:
        recovered = router.recover_on_startup()
        if recovered:
            LOGGER.info("Router recovered %d project(s): %s", len(recovered), ", ".join(recovered))
    except Exception:
        LOGGER.warning("Router recovery failed at startup", exc_info=True)
    try:
        router.start_dispatcher()
    except Exception:
        LOGGER.warning("Router dispatcher failed to start", exc_info=True)
    # Workspace deletion may touch many files or encounter locked files on Windows.
    # Keep startup's event loop responsive while doing this maintenance.
    await asyncio.to_thread(cleanup_expired_workspaces)
    global _CLEANUP_TASK
    _CLEANUP_TASK = asyncio.create_task(_cleanup_loop())
    lag_task = asyncio.create_task(_event_loop_monitor())
    try:
        yield
    finally:
        tasks = [lag_task]
        router_task = router.stop_dispatcher()
        if router_task is not None:
            tasks.append(router_task)
        if _CLEANUP_TASK:
            _CLEANUP_TASK.cancel()
            tasks.append(_CLEANUP_TASK)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


APP_VERSION = "3.0.0"
app = FastAPI(title="CamDub Studio API", version=APP_VERSION, lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        origin.strip()
        for origin in os.getenv(
            "KHMERDUB_CORS_ORIGINS",
            "http://localhost:3000,http://127.0.0.1:3000",
        ).split(",")
        if origin.strip()
    ],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(Exception)
async def _unhandled_error_handler(request: Request, exc: Exception):
    """Never answer a bare 500 again (v3.0).

    The frontend can only show what the backend sends; a bare
    "Internal Server Error" became the useless "error port 8000"
    toast. Log the traceback server-side and answer structured Khmer.
    """
    from fastapi.responses import JSONResponse

    LOGGER.exception("Unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=500,
        content={
            "detail": {
                "code": "INTERNAL_ERROR",
                "message": "មានបញ្ហាក្នុង backend។ សូមព្យាយាមម្ដងទៀត — ប្រសិនបើនៅតែបរាជ័យ សូមមើល log ក្នុង backend terminal។",
            }
        },
    )


def _temp_project_folder(project_id: str) -> Path:
    return config.temp_dir(db.get_settings()) / "projects" / project_id


def _project_workspace_paths(project: dict[str, Any]) -> list[Path]:
    paths = [_temp_project_folder(project["id"])]
    legacy_root = project.get("storage_root")
    if legacy_root:
        legacy = Path(str(legacy_root)).expanduser() / "projects" / project["id"]
        if legacy.resolve() != paths[0].resolve():
            paths.append(legacy)
    return paths


def _project_is_busy(project_id: str) -> bool:
    with _EXPORT_LOCK:
        exporting = project_id in _ACTIVE_EXPORTS
    return bool(
        jobs.is_running(project_id)
        or _ACTIVE_DOWNLOADS.get(project_id, 0)
        or exporting
    )


def _rmtree_collect_errors(folder: Path) -> list[str]:
    """Remove a tree, deleting everything deletable and reporting the rest.

    Plain shutil.rmtree() stops at the first locked file (Windows:
    a clip still open in the editor/export) AFTER already deleting
    part of the tree -- that is how project 21_ lost its source,
    background and ~3262 voice clips while 1088 clips remained, with
    no record of what was taken. Collect errors instead, so the
    caller knows the cleanup is incomplete and must not clear the
    project's media references.
    """
    errors: list[str] = []

    def _onerror(func, path, exc_info):  # noqa: ANN001 - shutil callback
        errors.append(f"{path}: {exc_info[1]}")

    shutil.rmtree(folder, onerror=_onerror)
    return errors


def cleanup_project_workspace(project: dict[str, Any]) -> int:
    if _project_is_busy(project["id"]):
        raise ValueError("A running project, export, or download cannot be cleaned up")
    removed_bytes = 0
    failures: list[str] = []
    for folder in _project_workspace_paths(project):
        if folder.is_dir():
            removed_bytes += sum(
                file.stat().st_size
                for file in folder.rglob("*")
                if file.is_file()
            )
            failures.extend(_rmtree_collect_errors(folder))
    if failures:
        # Incomplete: keep every DB reference so the remaining files
        # stay reachable and recoverable, and say so loudly.
        LOGGER.error(
            "Workspace cleanup INCOMPLETE for %s (%s): %d file(s) could not "
            "be removed, media references kept. First: %s",
            project["id"], project.get("status"), len(failures), failures[0],
        )
        raise OSError(
            f"Could not remove {len(failures)} file(s) for {project['id']}"
        )
    LOGGER.info(
        "Workspace cleanup removed %s (status=%s, %.1f MB)",
        project["id"], project.get("status"), removed_bytes / (1024 * 1024),
    )
    db.clear_project_media_refs(project["id"])
    if project.get("status") == "exported":
        db.update_project(project["id"], status="ready")
    return removed_bytes


def _project_expired(project: dict[str, Any], cutoff: float) -> bool:
    """True only for an EXPORTED project older than the retention cutoff.

    v3.0 safety rule, after the 21_ data loss: the old cleanup deleted
    the workspace of ANY project (ready, paused, failed, never
    exported) whose folder mtime was older than retention_hours
    (default 24 h) -- and a project folder's mtime does not move while
    clips are written inside its tts/ subfolder, so a finished,
    unexported movie became "expired" a day after its last top-level
    file changed. Retention now applies ONLY to projects the user has
    already exported, aged by the project's own updated_at.
    """
    if project.get("status") != "exported":
        return False
    if _project_is_busy(project["id"]):
        return False
    updated = str(project.get("updated_at") or "")
    try:
        from datetime import datetime, timezone

        stamp = datetime.strptime(updated, "%Y-%m-%dT%H:%M:%SZ").replace(
            tzinfo=timezone.utc
        ).timestamp()
    except (TypeError, ValueError):
        stamp = None
    if stamp is not None:
        return stamp < cutoff
    # No usable timestamp: fall back to the workspace folder mtime,
    # still only for exported projects.
    for workspace in _project_workspace_paths(project):
        try:
            if workspace.is_dir() and workspace.stat().st_mtime < cutoff:
                return True
        except OSError:
            continue
    return False


def cleanup_expired_workspaces() -> dict[str, int]:
    settings = db.get_settings()
    retention_hours = max(1, min(720, int(settings.get("retention_hours") or 24)))
    cutoff = time.time() - retention_hours * 3600
    projects = db.list_projects(limit=10000)
    cleaned = bytes_removed = skipped_unexported = 0
    known_paths: set[Path] = set()
    for project in projects:
        for workspace in _project_workspace_paths(project):
            known_paths.add(workspace.resolve())
        if not _project_expired(project, cutoff):
            if project.get("status") != "exported":
                skipped_unexported += 1
            continue
        try:
            bytes_removed += cleanup_project_workspace(project)
            cleaned += 1
        except (OSError, ValueError) as exc:
            LOGGER.warning(
                "Skipped expired workspace cleanup %s (%s)",
                project["id"],
                exc,
            )
    # Orphan folders (no DB row) are NEVER auto-deleted: if the DB row
    # is gone, those files may be the only copy of a movie. They are
    # counted and logged; the explicit manual cleanup can remove them.
    root = config.temp_dir(settings) / "projects"
    orphans = 0
    if root.exists():
        for folder in root.iterdir():
            try:
                if folder.is_dir() and folder.resolve() not in known_paths:
                    orphans += 1
            except OSError:
                continue
    if orphans:
        LOGGER.info(
            "Expired-workspace cleanup left %d orphan folder(s) untouched "
            "(no project row; delete manually if unwanted)",
            orphans,
        )
    return {
        "cleaned": cleaned,
        "bytes_removed": bytes_removed,
        "skipped_unexported": skipped_unexported,
        "orphans_kept": orphans,
    }


async def _cleanup_loop() -> None:
    while True:
        await asyncio.sleep(3600)
        await asyncio.to_thread(cleanup_expired_workspaces)


def media_url(path: str | None) -> str | None:
    if not path:
        return None
    if path.startswith(("http://", "https://")):
        return path
    parts = path.replace("\\", "/").lstrip("/").split("/")
    if len(parts) >= 3 and parts[0] == "projects" and PROJECT_ID_RE.fullmatch(parts[1]):
        relative = quote("/".join(parts[2:]), safe="/")
        return f"/api/projects/{parts[1]}/asset/{relative}"
    return "/media/" + quote(path.lstrip("/"), safe="/")


def project_media_ref(project_id: str, path: Path) -> str:
    """Build a stable media URL path for a project's selected storage drive."""
    return path.relative_to(project_dir(project_id).parent.parent).as_posix()


def resolve_media_file(asset_path: str) -> Path:
    """Resolve a media URL without allowing access outside the project folder."""
    parts = Path(asset_path.replace("\\", "/")).parts
    if len(parts) < 3 or parts[0] != "projects":
        raise HTTPException(status_code=404, detail="Media file not found")
    project_id = parts[1]
    if not PROJECT_ID_RE.fullmatch(project_id):
        raise HTTPException(status_code=404, detail="Media file not found")
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Media file not found")
    project_root = project_dir(project_id).resolve()
    candidate = project_root.joinpath(*parts[2:]).resolve()
    if project_root not in candidate.parents or not candidate.is_file():
        raise HTTPException(status_code=404, detail="Media file not found")
    return candidate


def _project_asset_file(project_id: str, relative_path: str) -> Path:
    if not PROJECT_ID_RE.fullmatch(project_id):
        raise HTTPException(status_code=404, detail="Media file not found")
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Media file not found")
    normalized = relative_path.replace("\\", "/")
    parts = Path(normalized).parts
    if not parts or any(part in {".", ".."} for part in parts) or Path(normalized).is_absolute():
        raise HTTPException(status_code=404, detail="Media file not found")
    allowed = {".mp4", ".mov", ".mkv", ".webm", ".mp3", ".wav", ".m4a", ".jpg", ".jpeg", ".png", ".webp"}
    candidate = (project_dir(project_id) / Path(*parts)).resolve()
    root = project_dir(project_id).resolve()
    if root not in candidate.parents or candidate.suffix.lower() not in allowed or not candidate.is_file():
        raise HTTPException(status_code=404, detail="Media file not found")
    return candidate


@app.get("/media/{asset_path:path}")
def serve_media(asset_path: str) -> FileResponse:
    candidate = resolve_media_file(asset_path)
    # Serve files under the temp workspace (the normal case: project media
    # lives under temp_dir/projects/<id>) or under the project's own
    # storage root (projects created under a previous temp folder).
    # Anything else is outside the project's media and is not served.
    roots = [config.temp_dir(db.get_settings())]
    parts = Path(asset_path.replace("\\", "/")).parts
    if len(parts) >= 2:
        project = db.get_project(parts[1])
        if project and project.get("storage_root"):
            roots.append(Path(str(project["storage_root"])).expanduser())
    for root in roots:
        try:
            candidate.relative_to(root.resolve())
            return FileResponse(candidate)
        except ValueError:
            continue
    raise HTTPException(status_code=404, detail="Media file not found")


@app.get("/api/projects/{project_id}/asset/{relative_path:path}")
def serve_project_asset(project_id: str, relative_path: str) -> FileResponse:
    candidate = _project_asset_file(project_id, relative_path)
    return FileResponse(candidate)


def _json_list(value: Any) -> list[Any]:
    if not value:
        return []
    if isinstance(value, list):
        return value
    try:
        parsed = json.loads(value)
        return parsed if isinstance(parsed, list) else []
    except (TypeError, ValueError):
        return []


def _json_dict(value: Any) -> dict[str, Any]:
    if not value:
        return {}
    if isinstance(value, dict):
        return value
    try:
        parsed = json.loads(value)
        return parsed if isinstance(parsed, dict) else {}
    except (TypeError, ValueError):
        return {}


def decorate_segment(seg: dict | None) -> dict | None:
    if not seg:
        return seg
    seg = dict(seg)
    # v3.0: never hand the UI an audio_url for a clip deleted from disk;
    # editor counters key off audio_url, so a stale URL lies as "ready".
    tts_path = seg.get("tts_path")
    audio_url = media_url(tts_path)
    if audio_url and tts_path and not str(tts_path).startswith(("http://", "https://")):
        parts = str(tts_path).replace("\\", "/").lstrip("/").split("/")
        candidate = None
        if len(parts) >= 3 and parts[0] == "projects":
            try:
                candidate = project_dir(parts[1]).joinpath(*parts[2:])
            except Exception:
                candidate = None
        if candidate is not None and not (candidate.is_file() and candidate.stat().st_size > 0):
            audio_url = None
    seg["audio_url"] = audio_url
    seg["locked"] = bool(seg.get("locked"))
    seg["refined"] = bool(seg.get("refined"))
    seg["non_dialogue"] = bool(seg.get("non_dialogue"))
    return seg


def decorate_project(project: dict | None) -> dict | None:
    if not project:
        return project
    project = dict(project)
    meta = project.get("source_meta") or {}
    project["thumbnail_url"] = media_url(project.get("thumbnail") or meta.get("thumbnail"))
    video = project.get("proxy_path") or project.get("source_path")
    project["video_url"] = (
        media_url(f"projects/{project['id']}/{video}") if video else None
    )
    background = project_dir(project["id"]) / "audio" / "background.wav"
    project["background_audio_url"] = (
        media_url(f"projects/{project['id']}/audio/background.wav")
        if background.is_file()
        else None
    )
    project["waveform"] = _json_list(project.get("waveform"))
    project["coverage"] = float(project.get("coverage") or 0)
    return project


def project_payload(project_id: str) -> dict[str, Any]:
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    segments = [decorate_segment(s) for s in db.get_segments(project_id)]
    speakers = []
    for spk in db.get_speakers(project_id):
        spk = dict(spk)
        spk["sample_url"] = media_url(spk.get("sample_path"))
        speakers.append(spk)
    decorated = decorate_project(project)
    # P5: counts are contractual ints on the project object. The row is
    # authoritative when populated; fall back to the just-loaded segments
    # / speakers so an old project never returns null or "—" after STT.
    translated = sum(1 for s in segments if (s.get("text_km_draft") or "").strip())
    decorated["sentence_count"] = int(decorated.get("sentence_count") or len(segments))
    decorated["speaker_count"] = int(decorated.get("speaker_count") or len(speakers))
    decorated["translated_count"] = int(decorated.get("translated_count") or translated)
    decorated["total_sentences"] = int(decorated.get("total_sentences") or len(segments))
    return {
        "project": decorated,
        "segments": segments,
        "speakers": speakers,
        "glossary": db.get_glossary(project_id),
        "segment_count": len(segments),
        "flags": db.get_flags(project_id),
        "chunks": db.get_chunks(project_id),
        # P6: the full contract job_state (stages[], error_code, realtime
        # factor, eta, device...). Raw db.get_job_state() is a subset of
        # this and is kept inside build_job_state's inputs, not replaced
        # by a second field, so the frontend reads one object.
        "job_state": jobs.build_job_state(project_id),
    }


# --------------------------------------------------------------------------- #
# Meta / health
# --------------------------------------------------------------------------- #
def ffmpeg_path() -> str | None:
    return media.ffmpeg()


async def _llm_check(settings: dict[str, Any]) -> dict[str, Any]:
    provider = (settings.get("llm_provider") or "demo").lower()
    live = llm_provider.is_live(settings)
    if provider == "ollama":
        import httpx

        try:
            async with httpx.AsyncClient(timeout=2.0) as client:
                res = await client.get((settings.get("ollama_url") or "http://127.0.0.1:11434").rstrip("/") + "/api/tags")
            return {"provider": provider, "live": res.status_code == 200, "detail": "ollama"}
        except Exception:
            return {"provider": provider, "live": False, "detail": "ollama unreachable"}
    if provider in {"gemini", "claude"} and live:
        import httpx

        endpoint = (
            "https://generativelanguage.googleapis.com/"
            if provider == "gemini"
            else "https://api.anthropic.com/"
        )
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                response = await client.get(endpoint)
            reachable = response.status_code < 500
            return {
                "provider": provider,
                "live": reachable,
                "detail": "provider network reachable" if reachable else "provider service unavailable",
            }
        except httpx.HTTPError:
            return {
                "provider": provider,
                "live": False,
                "detail": f"{provider} network unreachable; check internet/firewall",
            }
    return {"provider": provider, "live": live, "detail": "api key configured" if live else "not configured"}


def _fix_cmd(win: str, mac: str, linux: str) -> str:
    import sys

    if sys.platform.startswith("win"):
        return win
    if sys.platform == "darwin":
        return mac
    return linux


def _decorate(check: dict[str, Any], fix_km: str, fix_cmd: str) -> dict[str, Any]:
    return {**check, "fix_km": fix_km, "fix_cmd": fix_cmd}


# v3.0: the heavy probes below (ffmpeg/ffprobe/yt-dlp subprocesses,
# faster-whisper + sklearn + SpeechBrain imports -- SpeechBrain pulls
# in torch) used to run on EVERY /api/health and EVERY project start,
# with no cache. On John's 8 GB laptop one probe round can take tens
# of seconds, so POST /start sat in preflight until the frontend
# proxy timed out ("error port 8000") and the movie never started,
# even though /api/health eventually answered fine when idle.
# Cache the heavy, rarely-changing probes for 2 minutes; disk space
# (the one value that changes while a movie processes) stays fresh.
_HEALTH_PROBE_CACHE: dict[str, Any] = {"at": 0.0, "value": None}
_HEALTH_PROBE_TTL_SECONDS = 120.0
_HEALTH_PROBE_LOCK = threading.Lock()


def _heavy_health_probes() -> dict[str, Any]:
    now = time.monotonic()
    with _HEALTH_PROBE_LOCK:
        cached = _HEALTH_PROBE_CACHE.get("value")
        if cached is not None and now - float(_HEALTH_PROBE_CACHE["at"]) < _HEALTH_PROBE_TTL_SECONDS:
            return cached
    ff = media.ffmpeg_ok()
    if ff.get("ok") and ff.get("path"):
        try:
            proc = subprocess.run(
                [ff["path"], "-hide_banner", "-buildconf"],
                capture_output=True,
                text=True,
                timeout=15,
            )
            build = f"{proc.stdout}\n{proc.stderr}".lower()
            ff["libass"] = "libass" in build
            ff["harfbuzz"] = "harfbuzz" in build
        except Exception:
            ff["libass"] = None
            ff["harfbuzz"] = None
    value = {
        "ff": ff,
        "fp": media.ffprobe_ok(),
        "yt": media.ytdlp_status(),
        "stt": stt_provider.import_status(),
        "stt_cuda": stt_provider.cuda_runtime_status(),
        "diarization_ready": diarize_pipeline.available(),
        "edge_tts_ready": tts_edge.available(),
        "hw": hardware(),
    }
    with _HEALTH_PROBE_LOCK:
        _HEALTH_PROBE_CACHE.update(at=time.monotonic(), value=value)
    return value


def _local_health_probes(
    disk_path: Path,
    needed_bytes: int | None,
) -> dict[str, Any]:
    """Run synchronous binary, library, GPU, and disk checks off the event loop."""
    probes = dict(_heavy_health_probes())
    disk_ok = needed_bytes is None
    disk_free_bytes = 0
    try:
        disk = shutil.disk_usage(disk_path)
        disk_free_bytes = disk.free
        disk_gb = round(disk.free / (1024**3), 1)
        disk_ok = needed_bytes is None or disk.free >= needed_bytes
    except OSError:
        disk_gb = 0.0
    probes.update(
        disk_ok=disk_ok,
        disk_free_bytes=disk_free_bytes,
        disk_gb=disk_gb,
    )
    return probes


async def _health_data(
    storage_root: Path | None = None,
    *,
    needed_bytes: int | None = None,
) -> dict[str, Any]:
    settings = db.get_settings()
    disk_path = storage_root or config.temp_dir(settings)
    probes, llm = await asyncio.gather(
        asyncio.to_thread(_local_health_probes, disk_path, needed_bytes),
        _llm_check(settings),
    )
    ff = probes["ff"]
    fp = probes["fp"]
    yt = probes["yt"]
    stt = probes["stt"]
    stt_cuda = probes["stt_cuda"]
    diarization_ready = probes["diarization_ready"]
    edge_tts_ready = probes["edge_tts_ready"]
    hw = probes["hw"]
    disk_ok = probes["disk_ok"]
    disk_free_bytes = probes["disk_free_bytes"]
    disk_gb = probes["disk_gb"]
    checks = {
        "ffmpeg": _decorate(
            ff,
            "ត្រូវការ FFmpeg សម្រាប់ទាញ កាត់ និងនាំចេញវីដេអូ។",
            _fix_cmd(
                "winget install --id Gyan.FFmpeg -e",
                "brew install ffmpeg",
                "sudo apt install ffmpeg",
            ),
        ),
        "ffprobe": _decorate(
            fp,
            "FFprobe ជាជម្រើស — ប្រព័ន្ធប្រើ FFmpeg ជំនួសបាន។",
            _fix_cmd(
                "winget install --id Gyan.FFmpeg -e",
                "brew install ffmpeg",
                "sudo apt install ffmpeg",
            ),
        ),
        "ytdlp": _decorate(
            yt,
            "ត្រូវការ yt-dlp សម្រាប់ទាញវីដេអូពី URL។",
            "pip install -U yt-dlp",
        ),
        "faster_whisper": _decorate(
            stt,
            "ត្រូវការ faster-whisper សម្រាប់ស្តាប់សំឡេង។",
            "pip install -U faster-whisper",
        ),
        "diarization": {
            "ok": diarization_ready,
            "detail": (
                "Local SpeechBrain speaker-matching dependencies are installed"
                if diarization_ready
                else "SpeechBrain and scikit-learn are required for separate speaker voices"
            ),
            "fix_km": (
                "សូមដំឡើង SpeechBrain និង scikit-learn មុនពេលដំណើរការវីដេអូពិត។ "
                "ម៉ូដែលសាធារណៈនឹងទាញយកនៅពេលប្រើលើកដំបូង ហើយដំណើរការក្នុងម៉ាស៊ីននេះ។"
            ),
            "fix_cmd": ".\\.venv\\Scripts\\python.exe -m pip install -r backend\\requirements.txt",
        },
        "stt_cuda": {
            "ok": bool(stt_cuda.get("available")),
            "detail": stt_cuda.get("detail")
            or (
                f'{stt_cuda.get("device_count", 0)} CUDA device(s) available'
                if stt_cuda.get("available")
                else "CPU mode"
            ),
            "fix_km": "CUDA ជាជម្រើស — Whisper នៅតែអាចប្រើ CPU បាន។",
            "fix_cmd": _fix_cmd(
                r".\.venv\Scripts\python.exe -m pip install -r backend\requirements-gpu.txt",
                ".venv/bin/python -m pip install -r backend/requirements-gpu.txt",
                ".venv/bin/python -m pip install -r backend/requirements-gpu.txt",
            ),
        },
        "llm": _decorate(
            llm,
            "ត្រូវការ key Gemini/Claude ឬ Ollama សម្រាប់បកប្រែ។",
            "បើក Settings → AI provider",
        ),
        "edge_tts": _decorate(
            {"ok": edge_tts_ready},
            "ត្រូវការ edge-tts សម្រាប់សំឡេងខ្មែរ។",
            "pip install -U edge-tts",
        ),
        "disk": {
            "ok": disk_ok,
            "free_gb": disk_gb,
            "free_bytes": disk_free_bytes,
            "needed_bytes": needed_bytes,
            "detail": f"{disk_gb} GB free"
            + (f" · {needed_bytes / GIB:.2f} GB needed" if needed_bytes is not None else ""),
            "fix_km": f"ត្រូវការទំហំទំនេរយ៉ាងតិច {MIN_FREE_GB:g}GB។",
            "fix_cmd": "សម្អាតថាស ឬផ្លាស់ data/ ទៅថាសផ្សេង",
        },
    }
    ingest_keys = ["ffmpeg", "ytdlp", "disk"]
    stt_keys = ["faster_whisper"]
    tts_keys = ["edge_tts"]
    export_keys = ["ffmpeg"]
    start_keys = ingest_keys + stt_keys + tts_keys
    if needed_bytes is not None:
        start_keys.append("disk")
    start_blockers = [
        {"key": key, **checks[key]}
        for key in start_keys
        if not checks[key].get("ok") and not checks[key].get("live")
    ]
    llm_failure = (
        None
        if (checks["llm"].get("ok") or checks["llm"].get("live"))
        else {"key": "llm", **checks["llm"]}
    )
    required_failures = start_blockers + ([llm_failure] if llm_failure else [])
    ready = not required_failures
    return {
        "status": "ok" if ready else "setup",
        "version": app.version,
        "checks": checks,
        "required_failures": required_failures,
        "start_blockers": start_blockers,
        "llm_blocker": llm_failure,
        "can_start": not start_blockers,
        "stage_requirements": {
            "ingest": ingest_keys,
            "stt": stt_keys,
            "diarize": ["diarization"],
            "translate": ["llm"],
            "tts": tts_keys,
            "export": export_keys,
        },
        "ffmpeg": bool(ff.get("ok")),
        "ffprobe": bool(fp.get("ok")),
        "ytdlp": bool(yt.get("ok")),
        "faster_whisper": bool(stt.get("ok")),
        "edge_tts": edge_tts_ready,
        "llm_provider": settings.get("llm_provider"),
        "llm_live": bool(llm.get("live")),
        "tts_provider": settings.get("tts_provider"),
        "demo_enabled": config.DEMO_ENABLED,
        "chunk_seconds": config.CHUNK_SECONDS,
        "disk_free_gb": disk_gb,
        "temp_dir": str(disk_path),
        "temp_free_bytes": disk_free_bytes,
        "temp_needed_bytes": needed_bytes,
        "hardware": hw,
    }


@app.get("/api/health")
async def health(storage_drive: str | None = None) -> dict[str, Any]:
    storage_root = None
    if storage_drive:
        try:
            storage_root = storage_root_for_drive(storage_drive)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    return await _health_data(storage_root)


async def _project_start_health(project: dict[str, Any]) -> dict[str, Any]:
    """Apply estimate-based preflight to starts and resumed stages."""
    meta = _json_dict(project.get("source_meta"))
    needed_bytes = estimate_workspace_bytes(meta.get("size_mb"), project.get("duration"))
    actual_workspace = project_dir(project["id"])
    temp_path = await asyncio.to_thread(
        ensure_writable_directory, actual_workspace.parent.parent
    )
    health_data = await _health_data(temp_path, needed_bytes=needed_bytes)
    failures = health_data.get("start_blockers") or []
    if (
        project.get("source_type") != "demo"
        and not config.DEMO_ENABLED
        and not health_data["checks"]["diarization"].get("ok")
    ):
        failure = {"key": "diarization", **health_data["checks"]["diarization"]}
        failures.append(failure)
        health_data["start_blockers"] = failures
    if failures:
        missing = " · ".join(str(item.get("key")) for item in failures)
        disk_failure = next(
            (item for item in failures if item.get("key") == "disk"), None
        )
        if disk_failure:
            free_gb = float(disk_failure.get("free_bytes") or 0) / GIB
            required_gb = float(disk_failure.get("needed_bytes") or needed_bytes) / GIB
            message = (
                f"ថតបណ្ដោះអាសន្នមានទំហំទំនេរ {free_gb:.1f} GB ប៉ុន្តែវីដេអូនេះត្រូវការ "
                f"ប្រហែល {required_gb:.1f} GB។ សូមជ្រើសថតបណ្ដោះអាសន្នដែលមានទំហំគ្រប់គ្រាន់ក្នុង Settings។"
            )
        else:
            message = f"សូមបំពេញតម្រូវការដំណើរការមុនសិន ({missing})។"
        raise HTTPException(
            status_code=409,
            detail={
                "code": "PREFLIGHT_FAILED",
                "message": message,
                "checks": failures,
            },
        )
    free_bytes = int(health_data.get("temp_free_bytes") or 0)
    health_data["storage_warning"] = free_bytes < needed_bytes * 1.5
    health_data["temp_needed_bytes"] = needed_bytes
    return health_data


@app.get("/api/storage/drives")
def storage_drives() -> dict[str, Any]:
    return list_storage_drives()


@app.get("/api/storage")
def storage_info(
    source_size_mb: float | None = None,
    duration: float | None = None,
) -> dict[str, Any]:
    settings = db.get_settings()
    snapshot = storage_snapshot(config.temp_dir(settings), db.list_projects(limit=10000))
    needed = (
        estimate_workspace_bytes(source_size_mb, duration)
        if source_size_mb or duration
        else None
    )
    free = int(snapshot["free_bytes"])
    return {
        **snapshot,
        "needed_bytes": needed,
        "can_start": bool(snapshot["writable"] and (needed is None or free >= needed)),
        "warning": bool(needed and needed <= free < needed * 1.5),
        "retention_hours": max(1, min(720, int(settings.get("retention_hours") or 24))),
        "delete_after_download": bool(settings.get("delete_after_download", True)),
    }


@app.get("/api/storage/browse")
def browse_storage(path: str | None = None) -> dict[str, Any]:
    if not path:
        roots = []
        for drive in list_storage_drives().get("drives", []):
            drive_id = str(drive["id"])
            root = Path(f"{drive_id}\\") if re.fullmatch(r"[A-Za-z]:", drive_id) else Path(drive_id)
            roots.append({
                "name": f"Drive {drive_id}",
                "path": str(root),
                "free_bytes": int(float(drive.get("free_gb") or 0) * GIB),
            })
        return {"current": None, "parent": None, "folders": roots, "free_bytes": None}
    folder = Path(path).expanduser()
    if not folder.exists() or not folder.is_dir():
        raise HTTPException(status_code=400, detail="ថតនេះមិនអាចប្រើបានទេ។ សូមជ្រើសថតផ្សេង។")
    folder = folder.resolve()
    children = []
    try:
        for entry in folder.iterdir():
            try:
                if entry.is_dir() and not entry.name.startswith("."):
                    children.append({"name": entry.name, "path": str(entry)})
            except OSError:
                continue
    except OSError as exc:
        raise HTTPException(status_code=403, detail="អ្នកមិនមានសិទ្ធិមើលថតនេះទេ។ សូមជ្រើសថតផ្សេង។") from exc
    children.sort(key=lambda item: item["name"].casefold())
    try:
        usage = shutil.disk_usage(folder)
        free_bytes = usage.free
    except OSError:
        free_bytes = None
    parent = str(folder.parent) if folder.parent != folder else None
    return {"current": str(folder), "parent": parent, "folders": children[:300], "free_bytes": free_bytes}


class CreateStorageFolderBody(BaseModel):
    parent: str
    name: str = "CamDubTemp"


def _ensure_storage_directory(path: Path, *, drive_root: str | None = None) -> tuple[Path, bool]:
    """Create a writable storage folder, falling back inside app data on the same drive."""
    try:
        return ensure_writable_directory(path), False
    except OSError as exc:
        if drive_root:
            fallback_candidates = (
                Path(config.DATA_DIR) / "temporary" / path.name,
                Path(config.TEMP_DIR) / path.name,
            )
            seen: set[str] = set()
            for fallback in fallback_candidates:
                if fallback.drive.casefold() != drive_root.casefold():
                    continue
                identity = str(fallback).casefold()
                if identity in seen:
                    continue
                seen.add(identity)
                try:
                    return ensure_writable_directory(fallback), True
                except OSError:
                    continue
        raise OSError(
            f"Windows denied write access to '{path.parent}'. Free space does not grant "
            "permission; choose a folder your Windows account can write to."
        ) from exc


@app.post("/api/storage/create-folder")
def create_storage_folder(body: CreateStorageFolderBody) -> dict[str, Any]:
    name = body.name.strip()
    if not re.fullmatch(r"[A-Za-z0-9 _.-]{1,60}", name) or name in {".", ".."}:
        raise HTTPException(status_code=400, detail="ឈ្មោះថតអាចប្រើអក្សរអង់គ្លេស លេខ ដកឃ្លា និងសញ្ញា . - _ បាន។")
    parent = Path(body.parent).expanduser()
    if not parent.exists() or not parent.is_dir():
        raise HTTPException(status_code=400, detail="ថតមេមិនអាចប្រើបានទេ។ សូមជ្រើសថតម្ដងទៀត។")
    drive_root = parent.drive if parent.drive and parent.parent == parent else None
    try:
        created, used_fallback = _ensure_storage_directory(parent / name, drive_root=drive_root)
    except OSError as exc:
        raise HTTPException(status_code=400, detail=f"មិនអាចបង្កើតថតនេះបានទេ: {exc}") from exc
    return {
        "path": str(created),
        "used_fallback": used_fallback,
        "message": (
            f"Drive root is protected. Created the folder in {created} instead."
            if used_fallback
            else "Folder created."
        ),
    }


@app.post("/api/cleanup")
def cleanup_now() -> dict[str, Any]:
    """Manual cleanup: EXPORTED projects + orphan folders only.

    v3.0: this button used to delete the workspace of every project,
    exported or not -- one click could erase a finished unexported
    movie's source, background and voice clips. Unexported projects
    are now always skipped and counted in the reply.
    """
    settings = db.get_settings()
    projects = {project["id"]: project for project in db.list_projects(limit=10000)}
    cleaned = bytes_removed = skipped_running = skipped_unexported = 0
    known_paths: set[Path] = set()
    for project in projects.values():
        paths = _project_workspace_paths(project)
        known_paths.update(path.resolve() for path in paths)
        if not any(path.is_dir() for path in paths):
            continue
        if _project_is_busy(project["id"]):
            skipped_running += 1
            continue
        if project.get("status") != "exported":
            skipped_unexported += 1
            continue
        try:
            bytes_removed += cleanup_project_workspace(project)
            cleaned += 1
        except OSError as exc:
            LOGGER.exception("Unable to clean workspace for %s", project["id"])
            raise HTTPException(status_code=500, detail="មិនអាចសម្អាតឯកសារបណ្ដោះអាសន្នបានទេ។ សូមពិនិត្យ log ក្នុង backend terminal។") from exc
    root = ensure_writable_directory(config.temp_dir(settings)) / "projects"
    if root.exists():
        for folder in root.iterdir():
            if not folder.is_dir() or folder.resolve() in known_paths:
                continue
            try:
                bytes_removed += sum(file.stat().st_size for file in folder.rglob("*") if file.is_file())
                errors = _rmtree_collect_errors(folder)
                if errors:
                    raise OSError(errors[0])
                cleaned += 1
            except OSError as exc:
                LOGGER.exception("Unable to clean orphan workspace %s", folder)
                raise HTTPException(status_code=500, detail="មិនអាចសម្អាតឯកសារបណ្ដោះអាសន្នបានទេ។ សូមពិនិត្យ log ក្នុង backend terminal។") from exc
    return {
        "ok": True,
        "cleaned": cleaned,
        "bytes_removed": bytes_removed,
        "skipped_running": skipped_running,
        "skipped_unexported": skipped_unexported,
        "message_km": (
            f"បានសម្អាត {cleaned} គម្រោងដែលបាននាំចេញរួច។ "
            f"បានរំលង {skipped_unexported} គម្រោងដែលមិនទាន់នាំចេញ (ឯកសារនៅដដែល)។"
        ),
    }


@app.post("/api/projects/{project_id}/cleanup")
def cleanup_one_project(project_id: str, confirm: bool = False) -> dict[str, Any]:
    if not PROJECT_ID_RE.fullmatch(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    if _project_is_busy(project_id):
        raise HTTPException(status_code=409, detail="This project is processing, exporting, or being downloaded")
    if project.get("status") != "exported" and not confirm:
        # Guard the exact 21_ loss: deleting the workspace of a movie
        # that was never exported destroys its source/background/voice.
        raise HTTPException(
            status_code=409,
            detail={
                "code": "UNEXPORTED_PROJECT",
                "message": (
                    "គម្រោងនេះមិនទាន់បាននាំចេញទេ។ ការសម្អាតនឹងលុបវីដេអូដើម "
                    "សំឡេងផ្ទៃខាងក្រោយ និងសំឡេងខ្មែរទាំងអស់។ "
                    "សូមនាំចេញជាមុន ឬបញ្ជាក់ថាអ្នកពិតជាចង់លុប។"
                ),
            },
        )
    try:
        removed = cleanup_project_workspace(project)
    except OSError as exc:
        LOGGER.exception("Unable to clean workspace for %s", project_id)
        raise HTTPException(status_code=500, detail="មិនអាចសម្អាតឯកសារបណ្ដោះអាសន្នបានទេ។ សូមពិនិត្យ log ក្នុង backend terminal។") from exc
    return {"ok": True, "bytes_removed": removed, "text_preserved": True}


class PreviewBody(BaseModel):
    url: str


@app.post("/api/ingest/preview")
async def ingest_preview(body: PreviewBody) -> dict[str, Any]:
    url = (body.url or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail="សូមបញ្ចូលតំណ URL")
    try:
        info = await asyncio.to_thread(media.preview_url, url)
    except media.MediaUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    original = str(info.get("title") or "")
    return {
        "ok": True,
        "meta": {
            **info,
            "original_title": original,
            "title": clean_title(original) or original,
        },
    }


@app.get("/api/meta")
def meta() -> dict[str, Any]:
    return {
        "languages": LANGUAGES,
        "styles": STYLE_PRESETS,
        "presets": PRESETS,
        "voices": VOICES,
        "refine_modes": REFINE_MODES,
        "stages": STAGES,
    }


# --------------------------------------------------------------------------- #
# Projects
# --------------------------------------------------------------------------- #
@app.get("/api/projects")
def list_projects() -> dict[str, Any]:
    projects = [decorate_project(p) for p in db.list_projects()]
    return {"projects": projects}


@app.post("/api/projects")
async def create_project(
    title: str | None = Form(None),
    language: str = Form("zh"),
    style: str = Form("drama"),
    source_type: str = Form("upload"),
    url: str | None = Form(None),
    rights_confirmed: bool = Form(False),
    hard_subtitles: bool = Form(False),
    storage_drive: str | None = Form(None),
    file: UploadFile | None = File(None),
) -> dict[str, Any]:
    if source_type not in {"upload", "url", "demo"}:
        raise HTTPException(status_code=400, detail="ប្រភេទប្រភពមិនត្រឹមត្រូវ")
    if source_type == "demo" and not config.DEMO_ENABLED:
        raise HTTPException(
            status_code=400,
            detail="គំរូសាកល្បងត្រូវបានបិទ។ សូមបញ្ចូលវីដេអូ ឬតំណពិត។",
        )
    if source_type == "url" and not (url or "").strip():
        raise HTTPException(status_code=400, detail="សូមបញ្ចូលតំណ URL")
    if source_type == "upload" and file is None:
        raise HTTPException(status_code=400, detail="សូមជ្រើសឯកសារវីដេអូ")
    if source_type in {"url", "upload"} and not rights_confirmed:
        raise HTTPException(
            status_code=400,
            detail="សូមបញ្ជាក់ថាអ្នកមានសិទ្ធិប្រើវីដេអូនេះ មុនពេលបន្ត។",
        )

    if source_type == "upload" and file is not None and file.size:
        upload_temp = ensure_writable_directory(config.temp_dir(db.get_settings()))
        needed = estimate_workspace_bytes(file.size / (1024 * 1024), None)
        free = shutil.disk_usage(upload_temp).free
        if free < needed:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "INSUFFICIENT_TEMP_SPACE",
                    "message": f"Not enough free space in {upload_temp}. Estimated need: {needed / GIB:.2f} GB; available: {free / GIB:.2f} GB. Choose another temporary folder in Settings.",
                    "needed_bytes": needed,
                    "free_bytes": free,
                },
            )

    # The user's final save location is selected by the browser after export.
    # Record the temporary root per project so changing Settings later does not
    # orphan a project's media workspace.
    storage_root: Path | None = config.temp_dir(db.get_settings())

    fallback = {"upload": "គម្រោងថ្មី", "url": "វីដេអូពី URL", "demo": "គំរូសាកល្បង"}[source_type]
    meta: dict[str, Any] | None = None
    thumb: str | None = None
    duration = 0.0
    source_url = (url or "").strip() or None
    original_title = (title or "").strip()
    project_title = ""

    if source_type == "url" and source_url:
        try:
            meta = await asyncio.to_thread(media.preview_url, source_url)
        except media.MediaUnavailable as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        original_title = original_title or str(meta.get("title") or "")
        project_title = clean_title(original_title)
        duration = float(meta.get("duration") or 0)
        thumb = meta.get("thumbnail")
        meta = {**(meta or {}), "original_title": original_title}
        temp_path = ensure_writable_directory(config.temp_dir(db.get_settings()))
        needed = estimate_workspace_bytes(meta.get("size_mb"), duration)
        free = shutil.disk_usage(temp_path).free
        if free < needed:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "INSUFFICIENT_TEMP_SPACE",
                    "message": f"Not enough free space in {temp_path}. Estimated need: {needed / GIB:.2f} GB; available: {free / GIB:.2f} GB. Choose another temporary folder in Settings.",
                    "needed_bytes": needed,
                    "free_bytes": free,
                },
            )

    if not project_title:
        raw = original_title or (Path(file.filename).stem if file and file.filename else "")
        project_title = clean_title(raw) or fallback
        if source_type == "upload":
            meta = {"original_title": raw or project_title}

    project = db.create_project(
        title=project_title,
        source_type=source_type,
        storage_root=str(storage_root) if storage_root else None,
        source_url=source_url,
        language=language,
        style=style,
        duration=duration,
        rights_confirmed=rights_confirmed,
        source_meta=meta,
    )
    pid = project["id"]
    if hard_subtitles:
        db.update_project(pid, hard_subtitles=1)

    if source_type == "upload" and file is not None:
        ext = Path(file.filename or "source.mp4").suffix or ".mp4"
        project_folder = project_dir(pid)
        target = project_folder / f"source{ext}"
        try:
            max_source_mb = int(db.get_settings().get("max_source_mb", 4096))
            max_bytes = max_source_mb * 1024 * 1024 if max_source_mb > 0 else None
            written = 0
            with target.open("wb") as handle:
                while chunk := await file.read(1024 * 1024):
                    written += len(chunk)
                    if max_bytes is not None and written > max_bytes:
                        raise ValueError(f"Upload exceeds the configured {max_source_mb} MB limit.")
                    # v3.0: a synchronous write per MB on the event loop
                    # froze every other request (health, polling) for
                    # the whole upload of a movie-sized file.
                    await asyncio.to_thread(handle.write, chunk)
            size_mb = target.stat().st_size / (1024 * 1024)
        except Exception as exc:
            db.delete_project(pid)
            shutil.rmtree(project_folder, ignore_errors=True)
            raise HTTPException(status_code=400, detail=f"មិនអាចរក្សាទុកឯកសារ: {exc}") from exc
        db.update_project(pid, source_path=target.name, title=project_title, source_meta={**(meta or {}), "size_mb": size_mb})
    elif thumb:
        db.update_project(pid, thumbnail=thumb)

    return project_payload(pid)


@app.get("/api/projects/{project_id}")
def get_project(project_id: str) -> dict[str, Any]:
    # The export page polls this endpoint every 5s while a long export/TTS
    # run is writing to SQLite, so a transient DB read failure here used to
    # surface as a bare 500 with no reason. Guard it like the coverage
    # endpoint: log the traceback, answer 503 with a Khmer message.
    try:
        return project_payload(project_id)
    except HTTPException:
        raise
    except Exception as exc:
        LOGGER.exception("Project load failed for project %s", project_id)
        raise HTTPException(
            status_code=503,
            detail="មិនអាចផ្ទុកគម្រោងបានទេ។ សូមព្យាយាមម្ដងទៀត។",
        ) from exc


@app.get("/api/projects/{project_id}/timings")
def project_timings(project_id: str) -> dict[str, Any]:
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    return {"timings": db.get_stage_timings(project_id)}


@app.post("/api/projects/{project_id}/story-title/generate")
async def generate_project_story_title(project_id: str) -> dict[str, Any]:
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    if project.get("status") not in {"ready", "exported"}:
        raise HTTPException(status_code=409, detail="សូមរង់ចាំឱ្យដំណើរការវីដេអូបញ្ចប់សិន។")
    scheduled = jobs.schedule_story_title(project_id, force=True)
    current = db.get_project(project_id) or project
    return {
        "ok": scheduled or current.get("story_title_status") == "generating",
        "story_title": current.get("story_title"),
        "story_title_status": current.get("story_title_status"),
        "story_title_error": current.get("story_title_error"),
    }


@app.delete("/api/projects/{project_id}")
def remove_project(project_id: str) -> dict[str, Any]:
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    if _project_is_busy(project_id):
        raise HTTPException(
            status_code=409,
            detail="Please wait for processing, export, or download to finish before deleting this project.",
        )
    for folder in _project_workspace_paths(project):
        if folder.exists():
            try:
                shutil.rmtree(folder)
            except OSError as exc:
                LOGGER.exception("Unable to remove project workspace %s", folder)
                raise HTTPException(status_code=500, detail="មិនអាចលុបឯកសារបណ្ដោះអាសន្នរបស់គម្រោងបានទេ។") from exc
    db.delete_project(project_id)
    return {"ok": True}


class StartBody(BaseModel):
    test_seconds: float | None = None
    speed_preset: str = "balanced"


class ContinueBody(BaseModel):
    from_stage: str | None = None


@app.post("/api/projects/{project_id}/start")
async def start_project(project_id: str, body: StartBody | None = None) -> dict[str, Any]:
    """Queue a project and answer fast (v3.0).

    The old handler ran the full health probe round (subprocesses +
    SpeechBrain/torch imports, uncached), then router.dispatch_once()
    synchronously on the event loop -- including jobs.detect_device()
    importing torch -- before answering. On John's laptop that took
    longer than the frontend proxy timeout, so Start always showed
    "error port 8000" and the movie never processed, while /api/health
    (given unlimited time) passed. Now: cached probes, enqueue +
    dispatch in a worker thread, structured Khmer errors, and the
    dispatcher starts the job in the background either way.
    """
    try:
        project = db.get_project(project_id)
        if not project:
            raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោងនេះទេ")
        cooldown = jobs.cooldown_remaining(project_id)
        if cooldown:
            raise HTTPException(
                status_code=429,
                detail={
                    "code": "PROVIDER_COOLDOWN",
                    "message": f"AI provider កំពុងសម្រាកក្រោយដល់កំណត់ quota។ សូមរង់ចាំប្រហែល {cooldown} វិនាទី រួចចុចចាប់ផ្តើមម្ដងទៀត។",
                    "retry_after_seconds": cooldown,
                },
            )
        health_data = await _project_start_health(project)
        failures = health_data.get("start_blockers") or []
        if failures:
            names = " · ".join(str(item.get("key")) for item in failures)
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "PREFLIGHT_FAILED",
                    "message": f"ម៉ាស៊ីនមិនទាន់រួចរាល់ទេ ({names})។ សូមដោះស្រាយក្នុង Settings រួចព្យាយាមម្តងទៀត។",
                    "checks": failures,
                },
            )
        test_seconds = float(body.test_seconds or 0) if body else 0.0
        speed_preset = (body.speed_preset if body else "balanced").lower()
        if speed_preset not in {"fast", "balanced", "quality"}:
            raise HTTPException(status_code=422, detail="ល្បឿនដំណើរការមិនត្រឹមត្រូវទេ")
        db.update_project(project_id, speed_preset=speed_preset)
        if test_seconds > 0:
            db.update_project(project_id, test_seconds=test_seconds, test_done=0)
            jobs.reset_from(project_id, "stt")

        def _enqueue_and_dispatch() -> dict[str, Any]:
            result = router.enqueue(project_id)
            if not result.get("running"):
                # Start immediately when a slot is free; the 5s
                # dispatcher tick is the safety net either way.
                router.dispatch_once()
            return result

        enqueue_result = await asyncio.to_thread(_enqueue_and_dispatch)
        if enqueue_result.get("running"):
            return {"ok": False, "status": "already-running"}
        return {
            "ok": True,
            "status": "queued",
            "position": enqueue_result.get("position", 1),
            "device": router.device(),
            "llm_pending": bool((health_data.get("llm_blocker") or {}).get("key")),
            "llm_blocker": health_data.get("llm_blocker"),
            "test_seconds": test_seconds,
            "speed_preset": speed_preset,
        }
    except HTTPException:
        raise
    except Exception as exc:
        LOGGER.exception("Start failed for project %s", project_id)
        raise HTTPException(
            status_code=500,
            detail={
                "code": "START_FAILED",
                "message": "មិនអាចចាប់ផ្តើមដំណើរការបានទេ។ សូមព្យាយាមម្ដងទៀត — ប្រសិនបើនៅតែបរាជ័យ សូមមើល log ក្នុង backend terminal។",
            },
        ) from exc


@app.get("/api/router/status")
def router_status() -> dict[str, Any]:
    """Job router status: running list, queued list, cap, and device."""
    return router.get_status()


@app.get("/api/router/queue")
def router_queue() -> dict[str, Any]:
    """Job router queue: rows with project info, active first."""
    return {
        "queue": router.list_queue(),
        "max_concurrent": router.max_concurrent(),
        "device": router.device(),
    }


@app.post("/api/router/cancel/{project_id}")
def router_cancel(project_id: str) -> dict[str, Any]:
    """Cancel a queued or running job through the router."""
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោងនេះទេ")
    cancelled = router.cancel(project_id)
    return {"ok": cancelled, "project_id": project_id}


@app.post("/api/projects/{project_id}/resume")
async def resume_project(project_id: str) -> dict[str, Any]:
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    if jobs.is_running(project_id):
        return {"ok": False, "status": "already-running", **jobs.resume_info(project_id)}
    cooldown = jobs.cooldown_remaining(project_id)
    if cooldown:
        raise HTTPException(status_code=429, detail=f"AI provider cooldown active; retry in {cooldown} seconds.")
    await _project_start_health(project)
    # P2: describe what the resume will skip BEFORE starting, so the
    # response itself proves finished stages/batches are not repeated.
    info = jobs.resume_info(project_id)
    started = jobs.start(project_id, resume=True)
    return {"ok": started, "status": "queued" if started else "already-running", **info}


@app.post("/api/projects/{project_id}/retry-stage")
async def retry_stage_project(project_id: str, body: dict[str, Any]) -> dict[str, Any]:
    """Retry ONE failed stage only (P10). Other done stages are untouched."""
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    stage = str((body or {}).get("stage") or "").strip()
    if stage not in jobs.STAGE_KEYS:
        raise HTTPException(status_code=400, detail="Invalid pipeline stage")
    if jobs.is_running(project_id):
        return {"ok": False, "stage": stage, "status": "already-running"}
    cooldown = jobs.cooldown_remaining(project_id)
    if cooldown:
        raise HTTPException(status_code=429, detail=f"AI provider cooldown active; retry in {cooldown} seconds.")
    started = jobs.retry_stage(project_id, stage)
    return {"ok": started, "stage": stage}


@app.get("/api/projects/{project_id}/logs")
def project_logs(project_id: str) -> PlainTextResponse:
    """Download the structured per-job log as plain text (P10)."""
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    return PlainTextResponse(
        job_logs.read_text(project_id),
        headers={"Content-Disposition": f'attachment; filename="{project_id}.log"'},
    )


@app.post("/api/projects/{project_id}/continue")
async def continue_project(
    project_id: str, body: ContinueBody | None = None
) -> dict[str, Any]:
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    if body and body.from_stage and body.from_stage not in jobs.STAGE_KEYS:
        raise HTTPException(status_code=400, detail="Invalid pipeline stage")
    if jobs.is_running(project_id):
        return {"ok": False, "status": "already-running"}
    cooldown = jobs.cooldown_remaining(project_id)
    if cooldown:
        raise HTTPException(status_code=429, detail=f"AI provider cooldown active; retry in {cooldown} seconds.")
    await _project_start_health(project)
    db.update_project(project_id, test_seconds=0, test_done=1)
    if body and body.from_stage:
        jobs.reset_from(project_id, body.from_stage)
    else:
        finished = {
            s.get("key")
            for s in (project.get("stage_states") or [])
            if isinstance(s, dict) and s.get("status") == "done"
        }
        if "stt" in finished:
            jobs.reset_from(project_id, "stt")
    started = jobs.start(project_id, resume=True)
    return {"ok": started, "status": "queued" if started else "already-running"}


@app.get("/api/estimate")
def generic_estimate(duration: float = 0, stt_model: str | None = None) -> dict[str, Any]:
    hw = hardware()
    recommended = recommend_whisper(hw)
    settings = db.get_settings()
    model = stt_model or settings.get("stt_model") or recommended["model"]
    data = build_estimate(
        duration=duration,
        hw=hw,
        stt_model=model,
        llm_live=llm_provider.is_live(settings),
    )
    data["recommended"] = recommended
    data["llm_provider"] = settings.get("llm_provider")
    data["llm_model"] = settings.get("llm_model")
    data["label_km"] = "ការប៉ាន់ស្មាន — អាចខុសពីពេលវេលាពិត"
    return data


@app.get("/api/projects/{project_id}/estimate")
def project_estimate(project_id: str, stt_model: str | None = None) -> dict[str, Any]:
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    hw = hardware()
    recommended = recommend_whisper(hw)
    settings = db.get_settings()
    model = stt_model or settings.get("stt_model") or recommended["model"]
    count = len(db.get_segments(project_id)) or None
    data = build_estimate(
        duration=float(project.get("duration") or 0),
        hw=hw,
        stt_model=model,
        llm_live=llm_provider.is_live(settings),
        segment_count=count,
    )
    data["recommended"] = recommended
    data["llm_provider"] = settings.get("llm_provider")
    data["llm_model"] = settings.get("llm_model")
    data["test_seconds"] = float(project.get("test_seconds") or 0)
    data["label_km"] = "ការប៉ាន់ស្មាន — អាចខុសពីពេលវេលាពិត"
    return data


@app.post("/api/projects/{project_id}/detect-language")
def detect_language(project_id: str) -> dict[str, Any]:
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    stored = project.get("detected_language")
    if stored:
        parsed = _json_dict(stored)
        if parsed:
            return {"ok": True, "result": parsed}
    from pipeline.base import project_dir

    wav = project_dir(project_id) / "audio" / "full.wav"
    if not wav.exists():
        return {
            "ok": False,
            "result": {
                "lang": project.get("language") or "unknown",
                "confidence": 0.0,
                "mixed": False,
                "shares": {},
                "note_km": "មិនទាន់មានសំឡេងសម្រាប់រកឃើញ — នឹងរត់ពេលចាប់ផ្តើមដំណើរការ។",
            },
        }
    from providers import stt as stt_module

    settings = db.get_settings()
    samples = []
    try:
        for start in (0, 600, 1200):
            info = stt_module.detect_language(
                wav,
                start=start,
                window=20,
                size=settings.get("stt_model"),
                device=settings.get("stt_device"),
                compute=settings.get("stt_compute"),
            )
            if info:
                samples.append(info)
    except Exception as exc:
        return {"ok": False, "result": {"lang": project.get("language"), "confidence": 0.0, "mixed": False, "shares": {}, "note_km": str(exc)}}
    result = language_vote(samples) if samples else {
        "lang": project.get("language") or "unknown",
        "confidence": 0.0,
        "mixed": False,
        "shares": {},
    }
    db.update_project(project_id, detected_language=json.dumps(result, ensure_ascii=False))
    return {"ok": True, "result": result}


class ConfirmLanguageBody(BaseModel):
    language: str


@app.post("/api/projects/{project_id}/confirm-language")
async def confirm_language(project_id: str, body: ConfirmLanguageBody) -> dict[str, Any]:
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    valid = {item["id"] for item in LANGUAGES if item["id"] != "auto"}
    if body.language not in valid:
        raise HTTPException(status_code=400, detail="ភាសាមិនត្រឹមត្រូវ")
    cooldown = jobs.cooldown_remaining(project_id)
    if cooldown:
        raise HTTPException(status_code=429, detail=f"AI provider cooldown active; retry in {cooldown} seconds.")
    await _project_start_health(project)
    db.update_project(project_id, language=body.language, language_confirmed=1)
    started = jobs.start(project_id, resume=True)
    return {"ok": True, "status": "queued" if started else "already-running"}


@app.post("/api/projects/{project_id}/cancel")
def cancel_project(project_id: str) -> dict[str, Any]:
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    jobs.cancel(project_id)
    return {"ok": True, "status": "cancelled"}


@app.get("/api/projects/{project_id}/events")
async def project_events(project_id: str, request: Request) -> StreamingResponse:
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")

    async def stream():
        terminal = {"ready", "failed", "cancelled", "exported"}
        while True:
            if await request.is_disconnected():
                break
            project = db.get_project(project_id)
            if not project:
                break
            chunks = db.get_chunks(project_id)
            payload = {
                "id": project["id"],
                "status": project["status"],
                "progress": project["progress"],
                "current_stage": project["current_stage"],
                "stage_states": project["stage_states"],
                "error": project.get("error"),
                "duration": project.get("duration"),
                "job_state": jobs.build_job_state(project_id),
                "chunks_done": sum(1 for c in chunks if c.get("stt_status") == "done"),
                "chunks_total": len(chunks),
                "coverage": project.get("coverage") or 0,
            }
            yield f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
            if project["status"] in terminal:
                break
            await asyncio.sleep(0.55)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


# --------------------------------------------------------------------------- #
# Segments
# --------------------------------------------------------------------------- #
class SegmentPatch(BaseModel):
    text_km_final: str | None = None
    text_zh: str | None = None
    speaker_id: str | None = None
    locked: bool | None = None


@app.get("/api/projects/{project_id}/segments")
def list_segments(project_id: str) -> dict[str, Any]:
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    return {"segments": [decorate_segment(s) for s in db.get_segments(project_id)]}


@app.patch("/api/segments/{segment_id}")
def patch_segment(segment_id: int, body: SegmentPatch) -> dict[str, Any]:
    segment = db.get_segment(segment_id)
    if not segment:
        raise HTTPException(status_code=404, detail="រកមិនឃើញប្រយោគ")
    fields: dict[str, Any] = {}
    invalidate_tts = False
    invalidate_export = False
    if body.text_km_final is not None:
        fields["text_km_final"] = body.text_km_final
        fields["refined"] = 0
        db.clear_segment_flags(segment_id)
        # The text changed, so any earlier AI "pass" no longer applies:
        # drop its exemption so the next refresh checks the new text.
        db.clear_flag_exemptions(segment_id=segment_id)
        # The text changed, so an earlier "needs a human" verdict no longer
        # applies either: the AI may fix the new text.
        db.clear_repair_review(segment_id=segment_id)
        invalidate_tts = body.text_km_final != segment.get("text_km_final")
        invalidate_export = invalidate_tts
    if body.text_zh is not None:
        fields["text_zh"] = body.text_zh
        invalidate_export = invalidate_export or body.text_zh != segment.get("text_zh")
    if body.speaker_id is not None:
        speaker_id = body.speaker_id.strip() if isinstance(body.speaker_id, str) else body.speaker_id
        if speaker_id:
            speaker = db.get_speaker(speaker_id)
            if not speaker or speaker.get("project_id") != segment.get("project_id"):
                raise HTTPException(status_code=400, detail="តួអង្គនេះមិនស thuộc project នេះទេ")
            fields["speaker_id"] = speaker_id
            invalidate_tts = invalidate_tts or speaker_id != segment.get("speaker_id")
            invalidate_export = invalidate_export or speaker_id != segment.get("speaker_id")
        else:
            fields["speaker_id"] = None
            invalidate_tts = invalidate_tts or segment.get("speaker_id") is not None
            invalidate_export = invalidate_export or segment.get("speaker_id") is not None
    if body.locked is not None:
        fields["locked"] = body.locked
    if invalidate_tts:
        fields.update(tts_path=None, tts_duration=None, tts_status="pending")
    db.update_segment(segment_id, **fields)
    if invalidate_export:
        db.update_project(segment["project_id"], status="ready", export_path=None)
    return decorate_segment(db.get_segment(segment_id))  # type: ignore[return-value]


class RefineBody(BaseModel):
    mode: str = "natural"
    issue_note: str | None = None


class VerifyBody(BaseModel):
    override_coverage: bool = False


KHMER_RE = re.compile(r"[\u1780-\u17ff]")

REFINE_SYSTEM = (
    "You are a Khmer dubbing editor. Rewrite the target line in concise, natural "
    "spoken Khmer that fits its duration and follows the surrounding conversation. "
    "Use context to preserve references and replies. Never change the meaning, "
    "facts, names, numbers, or glossary terms, and never add information. Use "
    "correct Khmer spelling and grammar; never romanize. Reply with the Khmer line only."
)


async def refine_one(
    segment: dict,
    mode: str,
    settings: dict,
    context_before: list[dict] | None = None,
    context_after: list[dict] | None = None,
    issue_note: str | None = None,
) -> str:
    text = segment.get("text_km_final") or segment.get("text_km_draft") or ""
    if llm_provider.is_live(settings) and text:
        duration = max(0.25, float(segment["end"]) - float(segment["start"]))

        def context_text(lines: list[dict] | None) -> str:
            return "\n".join(
                f'{line.get("text_zh") or ""} => '
                f'{line.get("text_km_final") or line.get("text_km_draft") or ""}'
                for line in (lines or [])
            )

        prompt = (
            f"Tone: {mode}\n"
            f"Previous dialogue (context only):\n{context_text(context_before)}\n"
            f"Following dialogue (context only):\n{context_text(context_after)}\n"
            f"Target line: {segment.get('text_zh') or ''}\n"
            f"Current Khmer: {text}\n"
            + (f"Verifier issue to correct: {issue_note}\n" if issue_note else "")
            + f"Target spoken duration: {duration:.1f} seconds."
        )
        result = await llm_provider.complete(prompt, REFINE_SYSTEM, settings)
        if result:
            candidate = result.splitlines()[0].strip().strip('"“”')
            if candidate and valid_khmer(candidate):
                return candidate
    return style_text(text, segment.get("style", "default"), mode)


@app.post("/api/segments/{segment_id}/refine")
async def refine_segment(segment_id: int, body: RefineBody) -> dict[str, Any]:
    segment = db.get_segment(segment_id)
    if not segment:
        raise HTTPException(status_code=404, detail="រកមិនឃើញប្រយោគ")
    if segment.get("locked"):
        raise HTTPException(status_code=409, detail="ប្រយោគនេះត្រូវបានចាក់សោ")
    settings = db.get_settings()
    all_segments = db.get_segments(segment["project_id"])
    position = next(i for i, item in enumerate(all_segments) if item["id"] == segment_id)
    context_before = [
        s for s in all_segments[:position] if not s.get("non_dialogue")
    ][-2:]
    context_after = [
        s for s in all_segments[position + 1 :] if not s.get("non_dialogue")
    ][:2]
    try:
        refined = await refine_one(
            segment,
            body.mode,
            settings,
            context_before,
            context_after,
            body.issue_note,
        )
    except LLMError as exc:
        # The AI provider failed: answer with a Khmer message instead of
        # a bare 500. The raw provider error stays in the server log only.
        LOGGER.exception("Refine failed for segment %s", segment_id)
        raise HTTPException(
            status_code=502,
            detail="AI កែលម្អប្រយោគបរាជ័យ។ សូមពិនិត្យការភ្ជាប់ AI ក្នុង Settings រួចព្យាយាមម្ដងទៀត។",
        ) from exc
    fields = {"text_km_final": refined, "refined": 1}
    changed = refined != (segment.get("text_km_final") or "")
    if changed:
        fields.update(tts_path=None, tts_duration=None, tts_status="pending")
        db.clear_segment_flags(segment_id)
        # New text: an earlier "needs a human" verdict no longer applies.
        db.clear_repair_review(segment_id=segment_id)
    db.update_segment(segment_id, **fields)
    if changed:
        db.update_project(segment["project_id"], status="ready", export_path=None)
    return decorate_segment(db.get_segment(segment_id))  # type: ignore[return-value]


@app.post("/api/projects/{project_id}/refine")
async def refine_all(project_id: str, body: RefineBody) -> dict[str, Any]:
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    settings = db.get_settings()
    updated = []
    failed = 0
    llm_error: str | None = None
    changed_any = False
    segments = [s for s in db.get_segments(project_id) if not s.get("non_dialogue")]
    for position, segment in enumerate(segments):
        if segment.get("locked"):
            continue
        try:
            refined = await refine_one(
                segment,
                body.mode,
                settings,
                segments[max(0, position - 2) : position],
                segments[position + 1 : position + 3],
            )
        except LLMError as exc:
            # The AI provider failed: stop instead of hammering it once per
            # remaining line, and report how many lines already succeeded.
            LOGGER.exception("Refine failed for segment %s in project %s", segment["id"], project_id)
            failed += 1
            if llm_error is None:
                llm_error = "AI កែលម្អប្រយោគបរាជ័យ។ សូមពិនិត្យការភ្ជាប់ AI ក្នុង Settings រួចព្យាយាមម្ដងទៀត។"
            break
        fields = {"text_km_final": refined, "refined": 1}
        changed = refined != (segment.get("text_km_final") or "")
        if changed:
            changed_any = True
            fields.update(tts_path=None, tts_duration=None, tts_status="pending")
            db.clear_segment_flags(segment["id"])
            # New text: an earlier "needs a human" verdict no longer applies.
            db.clear_repair_review(segment_id=segment["id"])
        db.update_segment(segment["id"], **fields)
        segment["text_km_final"] = refined
        updated.append(segment["id"])
    if changed_any:
        db.update_project(project_id, status="ready", export_path=None)
    return {
        "ok": bool(not failed or updated),
        "updated": len(updated),
        "succeeded": len(updated),
        "failed": failed,
        "error": llm_error,
        "segments": [decorate_segment(s) for s in db.get_segments(project_id)],
    }



# --------------------------------------------------------------------------- #
# Voice-file honesty (v3.0)
#
# Coverage used to be computed from DB text only: project 21_ showed
# coverage 1.0 / missing 0 while its source, background and ~3262 of
# 4350 voice clips were gone from disk. These helpers check the real
# files. Path resolution is done ONCE per project (the old
# _missing_audio_segments called resolve_media_file() per segment,
# which does two DB queries + a mkdir per call -- 4635 segments meant
# ~10000 DB round-trips inside the export gate).
# --------------------------------------------------------------------------- #
def _segment_clip_candidates(project_id: str, seg: dict) -> list[Path]:
    """Files that could hold this segment's voice, best first.

    Includes the conventional tts/seg_<idx>.wav|mp3 even when the DB
    reference was cleared (cleanup) -- those clips still exist on disk
    for 21_ and must be counted/adopted, not regenerated.
    """
    root = project_dir(project_id)
    candidates: list[Path] = []
    tts_path = seg.get("tts_path")
    if tts_path:
        raw = Path(str(tts_path).replace("\\", "/"))
        if raw.is_absolute():
            candidates.append(raw)
        else:
            parts = raw.parts
            if len(parts) >= 3 and parts[0] == "projects" and parts[1] == project_id:
                candidates.append(root.joinpath(*parts[2:]))
            else:
                candidates.append(root / raw)
    idx = seg.get("idx")
    if idx is not None:
        for ext in (".wav", ".mp3"):
            candidate = root / "tts" / f"seg_{idx}{ext}"
            if candidate not in candidates:
                candidates.append(candidate)
    return candidates


def _voice_file_present(project_id: str, seg: dict) -> Path | None:
    """Existing non-empty voice file for a segment (stat only, fast)."""
    for candidate in _segment_clip_candidates(project_id, seg):
        try:
            if candidate.is_file() and candidate.stat().st_size > 0:
                return candidate
        except OSError:
            continue
    return None


def _voice_coverage(project_id: str, segments: list[dict]) -> dict[str, Any]:
    """Real on-disk voice/source/background presence for the UI + gate."""
    project = db.get_project(project_id) or {}
    spoken = [
        seg for seg in segments
        if not seg.get("non_dialogue") and (seg.get("text_km_final") or "").strip()
    ]
    missing_lines: list[int] = []
    adoptable = 0
    for seg in spoken:
        present = _voice_file_present(project_id, seg)
        if present is None:
            missing_lines.append(_safe_int(seg.get("idx")) + 1)
        elif not seg.get("tts_path"):
            adoptable += 1
    root = project_dir(project_id)
    source_rel = project.get("source_path")
    source_present = bool(
        source_rel and (root / str(source_rel)).is_file()
        and (root / str(source_rel)).stat().st_size > 0
    ) or any(
        path.is_file() and path.stat().st_size > 0
        for path in root.glob("source.*")
        if not path.name.endswith((".part", ".ytdl"))
    )
    background = root / "audio" / "background.wav"
    background_present = background.is_file() and background.stat().st_size > 0
    return {
        "voice_total": len(spoken),
        "voice_present": len(spoken) - len(missing_lines),
        "voice_missing": len(missing_lines),
        "voice_missing_line_numbers": missing_lines[:100],
        "voice_adoptable": adoptable,
        "source_present": source_present,
        "background_present": background_present,
    }


@app.get("/api/projects/{project_id}/coverage")
def project_coverage(project_id: str) -> dict[str, Any]:
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    settings = db.get_settings()
    require_coverage = settings.get("require_coverage", True)
    try:
        segments = db.get_segments(project_id)
        refresh_basic_flags(project_id, segments)
        spoken = [s for s in segments if not s.get("non_dialogue")]
        coverage = coverage_of(segments)
        missing = sum(1 for s in spoken if not valid_khmer(s.get("text_km_final")))
        flags = db.get_flags(project_id)
        translation_issues = translation_issue_count(flags, spoken)
        # v3.0: real files, not just DB text. A project whose voice
        # clips / source were deleted can no longer claim 100%.
        voice = _voice_coverage(project_id, segments)
    except HTTPException:
        raise
    except Exception as exc:
        LOGGER.exception("Coverage check failed for project %s", project_id)
        raise HTTPException(
            status_code=503,
            detail="មិនអាចផ្ទៀងផ្ទាត់ការត្រៀមនាំចេញបានទេ។ សូមព្យាយាមម្ដងទៀត។",
        ) from exc
    blocking = bool(
        require_coverage
        and (
            missing
            or translation_issues
            or voice["voice_missing"]
            or (segments and not voice["source_present"])
        )
    )
    return {
        "coverage": coverage,
        "missing": missing,
        "total": len(spoken),
        "flags": flags,
        "translation_issues": translation_issues,
        "blocking": blocking,
        **voice,
    }


@app.get("/api/projects/{project_id}/copyright-check")
def project_copyright_check(project_id: str) -> dict[str, Any]:
    """Phase 1 — Copyright Risk Check (read-only).

    Deterministic local assessment only: no network, no AI, no project
    data is changed. The assessment can never guarantee no strike —
    dubbing does not remove the original owner's copyright.
    """
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    assessment = assess_copyright_risk(project)
    return {
        **assessment,
        "project_id": project_id,
        "title": project.get("title"),
        "source_type": project.get("source_type"),
        "duration": project.get("duration"),
        "rights_confirmed": bool(project.get("rights_confirmed")),
    }


class RepairBody(BaseModel):
    # Retry only these segments (e.g. the failed_segment_ids from a
    # previous repair result) instead of re-reviewing every flag.
    segment_ids: list[int] | None = None
    retry_failed_only: bool = False


@app.post("/api/projects/{project_id}/repair-translation-issues")
async def repair_translation_issues(
    project_id: str, body: RepairBody | None = None
) -> dict[str, Any]:
    """Review flagged dialogue, fix clear translation errors, then resume media work.

    v3.0: per-batch resilience lives in review_flagged_segments -- one
    bad AI reply no longer aborts the whole repair with a bare 500 and
    saves nothing. The reply is structured: fixed / remaining /
    failed_batches / needs_human_line_numbers, and failed batches can
    be retried alone via {"segment_ids": [...]}.
    """
    only_ids = None
    if body and body.segment_ids:
        only_ids = [int(sid) for sid in body.segment_ids]
    return await _repair_flagged_segments(
        project_id, start_reprocess=True, only_segment_ids=only_ids
    )


async def _repair_flagged_segments(
    project_id: str,
    *,
    start_reprocess: bool = True,
    only_segment_ids: list[int] | None = None,
) -> dict[str, Any]:
    """Review flagged dialogue and fix clear translation errors.

    Shared by the repair endpoint and export auto-fix. When
    ``start_reprocess`` is False (export auto-fix), the caller regenerates
    the voice itself instead of starting the pipeline, because the export
    runs on a worker thread with no event loop to own the pipeline task.
    """
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    if jobs.is_running(project_id):
        raise HTTPException(status_code=409, detail="គម្រោងកំពុងដំណើរការ សូមរង់ចាំឱ្យចប់សិន")

    settings = db.get_settings()
    if not llm_provider.is_live(settings):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "LLM_NOT_CONNECTED",
                "message": "សូមភ្ជាប់ AI provider និង API key មុនពេលជួសជុលប្រយោគ (Settings → AI provider → Test connection)។",
            },
        )

    try:
        result = await review_flagged_segments(
            project_id, settings, only_segment_ids=only_segment_ids
        )
    except Exception as exc:
        # review_flagged_segments itself no longer raises for a bad
        # batch/provider error; this is only for unexpected failures.
        LOGGER.exception("Translation repair failed for project %s", project_id)
        raise HTTPException(
            status_code=503,
            detail={
                "code": "REPAIR_FAILED",
                "message": "ការជួសជុលដោយ AI បរាជ័យ។ ប្រយោគដែលបានកែរួចត្រូវបានរក្សាទុក។ សូមព្យាយាមម្ដងទៀត។",
            },
        ) from exc

    changed_ids = result.get("changed_ids") or []
    reprocess_started = False
    reprocess_error: str | None = None
    if changed_ids and start_reprocess:
        try:
            db.update_project(project_id, status="ready", export_path=None, error=None)
            jobs.reset_from(project_id, "tts")
            reprocess_started = jobs.start(project_id, resume=True)
        except Exception:
            LOGGER.exception("Translation repair could not restart TTS for project %s", project_id)
            reprocess_error = "ការជួសជុលបានរក្សាទុក ប៉ុន្តែការចាប់ផ្តើមបង្កើតសំឡេងឡើងវិញបរាជ័យ។ សូមចុច Resume នៅទំព័រ Processing។"

    failed_batches = result.get("failed_batches") or []
    return {
        "ok": bool(result.get("ok", True)),
        "reviewed": result.get("reviewed", 0),
        "changed": result.get("changed", 0),
        "locked": result.get("locked", 0),
        "remaining": result.get("remaining", 0),
        "fixed": result.get("fixed") or [],
        "fixed_line_numbers": result.get("fixed_line_numbers") or [],
        "failed_batches": failed_batches,
        "failed_segment_ids": result.get("failed_segment_ids") or [],
        "needs_human": result.get("needs_human") or [],
        "needs_human_line_numbers": result.get("needs_human_line_numbers") or [],
        "error_km": result.get("error_km"),
        "reprocess_started": reprocess_started,
        "reprocess_error": reprocess_error,
        "coverage": result.get("coverage", 0.0),
        "details": {
            "fixed": result.get("fixed") or [],
            "passed": result.get("passed") or [],
            "needs_human": result.get("needs_human") or [],
            "skipped": result.get("skipped") or 0,
            "failed_batches": failed_batches,
        },
    }


@app.post("/api/projects/{project_id}/verify")
async def verify_project(project_id: str) -> dict[str, Any]:
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    from pipeline import verify as verify_stage

    async def _noop(_pct: float) -> None:
        return None

    project = db.get_project(project_id)
    try:
        # Check only: the /verify endpoint must not start the auto-repair
        # loop (that runs inside the pipeline's verify stage).
        await verify_stage.run(project, _noop, auto_repair=False)
    except Exception as exc:
        # Never surface the raw error text: log it server-side and answer
        # with a short Khmer message.
        LOGGER.exception("Verify failed for project %s", project_id)
        raise HTTPException(
            status_code=409,
            detail="មិនអាចផ្ទៀងផ្ទាត់គម្រោងបានទេ។ សូមព្យាយាមម្ដងទៀត។",
        ) from exc
    segments = db.get_segments(project_id)
    return {
        "ok": True,
        "coverage": coverage_of(segments),
        "flags": db.get_flags(project_id),
        "total": len(segments),
    }


# --------------------------------------------------------------------------- #
# Recovery (v3.0): re-link a source video + regenerate ONLY missing voice
#
# Built for project 21_ (prj_352e664d7e): script/timing/speakers intact
# in SQLite, source + background deleted, 1088 of 4350 voice clips left
# on disk with their DB references cleared. Recovery must preserve the
# script, adopt every clip that still exists, and synthesise only the
# lines that are truly missing -- never restart the movie from zero.
# --------------------------------------------------------------------------- #
_RECOVERY_JOBS: dict[str, dict[str, Any]] = {}
_RECOVERY_LOCK = threading.Lock()


def _voice_recovery_plan(project_id: str, segments: list[dict]) -> dict[str, Any]:
    """Classify dialogue lines: ready / adoptable / missing-or-silent.

    Pure selection (no synthesis, no DB writes) so it is unit-testable
    and the UI can show honest counts before anything runs.
    """
    ready: list[dict] = []
    adoptable: list[tuple[dict, Path]] = []
    missing: list[dict] = []
    for seg in segments:
        if seg.get("non_dialogue"):
            continue
        if not (seg.get("text_km_final") or "").strip():
            continue
        present = _voice_file_present(project_id, seg)
        if present is not None and _clip_has_voice(present):
            if seg.get("tts_path") and seg.get("tts_status") == "ready":
                ready.append(seg)
            else:
                adoptable.append((seg, present))
        else:
            missing.append(seg)
    return {"ready": ready, "adoptable": adoptable, "missing": missing}


def _adopt_existing_clips(project_id: str, adoptable: list[tuple[dict, Path]]) -> int:
    """Re-link on-disk clips into the DB (tts_path/status/duration)."""
    adopted = 0
    root = project_dir(project_id).parent.parent
    for seg, clip in adoptable:
        try:
            rel = clip.resolve().relative_to(root.resolve()).as_posix()
        except ValueError:
            rel = f"projects/{project_id}/tts/{clip.name}"
        duration = seg.get("tts_duration") or media.clip_duration(clip)
        db.update_segment(
            seg["id"], tts_path=rel, tts_duration=duration, tts_status="ready"
        )
        seg["tts_path"] = rel
        seg["tts_duration"] = duration
        seg["tts_status"] = "ready"
        adopted += 1
    return adopted


async def _run_voice_recovery(project_id: str) -> None:
    """Adopt existing clips, then synthesise ONLY the missing ones.

    Resumable by construction: every run re-scans the disk, so lines
    already adopted/generated are skipped and a rate-limit pause or
    backend restart loses nothing.
    """
    with _RECOVERY_LOCK:
        job = _RECOVERY_JOBS.setdefault(project_id, {})
        job.update(status="running", phase="scanning", error_km=None)
    try:
        project = db.get_project(project_id)
        if not project:
            raise ValueError("រកមិនឃើញគម្រោង")
        segments = db.get_segments(project_id)
        plan = await asyncio.to_thread(_voice_recovery_plan, project_id, segments)
        adopted = await asyncio.to_thread(
            _adopt_existing_clips, project_id, plan["adoptable"]
        )
        missing = plan["missing"]
        with _RECOVERY_LOCK:
            job.update(
                phase="synthesizing",
                total_dialogue=len(plan["ready"]) + len(plan["adoptable"]) + len(missing),
                already_ready=len(plan["ready"]),
                adopted=adopted,
                missing_total=len(missing),
                generated=0,
                failed=0,
                failed_line_numbers=[],
            )
        settings = db.get_settings()
        speakers = {s["id"]: s for s in db.get_speakers(project_id)}
        semaphore = asyncio.Semaphore(4)

        async def _one(seg: dict) -> None:
            async with semaphore:
                speaker = speakers.get(seg.get("speaker_id") or "", {})
                voice = _voice_for_speaker(speaker, settings)
                preset = speaker.get("preset") or "adult"
                try:
                    path, duration = await synthesize_one(
                        project_id, seg, voice, preset, settings
                    )
                    if not path:
                        raise TTSError("មិនមានសំឡេងត្រូវបានបង្កើតទេ", kind="invalid")
                    db.update_segment(
                        seg["id"],
                        tts_path=path,
                        tts_duration=duration,
                        tts_status="ready",
                    )
                    with _RECOVERY_LOCK:
                        job["generated"] = int(job.get("generated") or 0) + 1
                except Exception as exc:
                    LOGGER.warning(
                        "Voice recovery failed for %s line %s (%s)",
                        project_id, _safe_int(seg.get("idx")) + 1,
                        type(exc).__name__,
                    )
                    with _RECOVERY_LOCK:
                        job["failed"] = int(job.get("failed") or 0) + 1
                        lines = job.setdefault("failed_line_numbers", [])
                        if len(lines) < 100:
                            lines.append(_safe_int(seg.get("idx")) + 1)
                    if isinstance(exc, TTSRateLimitError):
                        raise

        # Gather in waves so a rate-limit stops new work instead of
        # burning every remaining line against a dead quota.
        wave = 32
        for offset in range(0, len(missing), wave):
            results = await asyncio.gather(
                *(_one(seg) for seg in missing[offset : offset + wave]),
                return_exceptions=True,
            )
            if any(isinstance(r, TTSRateLimitError) for r in results):
                with _RECOVERY_LOCK:
                    job.update(
                        status="paused",
                        phase="rate_limited",
                        error_km="Edge TTS quota/rate limit អស់ហើយ។ សំឡេងដែលបង្កើតរួចត្រូវបានរក្សាទុក — ចុចបង្កើតសំឡេងដែលខ្វះម្ដងទៀតក្រោយរង់ចាំមួយសន្ទុះ វានឹងបន្តតែប្រយោគដែលនៅខ្វះ។",
                    )
                return
        with _RECOVERY_LOCK:
            job.update(status="done", phase="done")
    except Exception as exc:
        LOGGER.exception("Voice recovery failed for %s", project_id)
        with _RECOVERY_LOCK:
            job.update(
                status="failed",
                phase="failed",
                error_km=f"ការបង្កើតសំឡេងដែលខ្វះបរាជ័យ៖ {exc}",
            )


class RecoverVoiceBody(BaseModel):
    dry_run: bool = False


@app.post("/api/projects/{project_id}/recover-voice")
async def recover_voice(
    project_id: str, body: RecoverVoiceBody | None = None
) -> dict[str, Any]:
    """Adopt surviving clips + regenerate ONLY missing/zero/silent voice."""
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    if jobs.is_running(project_id):
        raise HTTPException(
            status_code=409,
            detail="គម្រោងកំពុងដំណើរការ សូមរង់ចាំឱ្យចប់សិន",
        )
    segments = db.get_segments(project_id)
    plan = await asyncio.to_thread(_voice_recovery_plan, project_id, segments)
    summary = {
        "ok": True,
        "total_dialogue": len(plan["ready"]) + len(plan["adoptable"]) + len(plan["missing"]),
        "already_ready": len(plan["ready"]),
        "adoptable": len(plan["adoptable"]),
        "missing": len(plan["missing"]),
        "missing_line_numbers": [
            _safe_int(seg.get("idx")) + 1 for seg in plan["missing"][:100]
        ],
    }
    if body and body.dry_run:
        return {**summary, "status": "dry_run"}
    with _RECOVERY_LOCK:
        existing = _RECOVERY_JOBS.get(project_id) or {}
        if existing.get("status") == "running":
            return {**summary, "status": "already-running", "job": dict(existing)}
        _RECOVERY_JOBS[project_id] = {"status": "queued", "phase": "queued"}
    task = asyncio.create_task(_run_voice_recovery(project_id))
    with _RECOVERY_LOCK:
        _RECOVERY_JOBS[project_id]["_task"] = task
    return {**summary, "status": "started"}


@app.get("/api/projects/{project_id}/recover-voice/status")
def recover_voice_status(project_id: str) -> dict[str, Any]:
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    with _RECOVERY_LOCK:
        job = dict(_RECOVERY_JOBS.get(project_id) or {"status": "idle"})
    job.pop("_task", None)
    return {"ok": True, "job": job}


@app.post("/api/projects/{project_id}/relink-source")
async def relink_source(
    project_id: str,
    file: UploadFile = File(...),
    force: bool = Form(False),
) -> dict[str, Any]:
    """Re-upload the source video for an EXISTING project.

    Script, timing, speakers and voice clips are untouched. The new
    file's duration is checked against the project's known duration;
    a mismatch is refused (409, nothing overwritten) unless force=true,
    so the wrong movie can never silently replace the right one.
    """
    force = force is True  # Form(False) default when called directly
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    if jobs.is_running(project_id) or _project_is_busy(project_id):
        raise HTTPException(
            status_code=409,
            detail="គម្រោងកំពុងដំណើរការ សូមរង់ចាំឱ្យចប់សិន",
        )
    ext = Path(file.filename or "source.mp4").suffix or ".mp4"
    folder = project_dir(project_id)
    temporary = folder / f"source.relink.tmp{ext}"
    target = folder / f"source{ext}"
    try:
        max_source_mb = int(db.get_settings().get("max_source_mb", 4096))
        max_bytes = max_source_mb * 1024 * 1024 if max_source_mb > 0 else None
        written = 0
        with temporary.open("wb") as handle:
            while chunk := await file.read(1024 * 1024):
                written += len(chunk)
                if max_bytes is not None and written > max_bytes:
                    raise ValueError(
                        f"Upload exceeds the configured {max_source_mb} MB limit."
                    )
                await asyncio.to_thread(handle.write, chunk)
    except Exception as exc:
        temporary.unlink(missing_ok=True)
        raise HTTPException(
            status_code=400, detail=f"មិនអាចរក្សាទុកឯកសារ: {exc}"
        ) from exc
    info = await asyncio.to_thread(media.probe, temporary)
    duration = float((info or {}).get("duration") or 0)
    expected = float(project.get("duration") or 0)
    if duration <= 0:
        temporary.unlink(missing_ok=True)
        raise HTTPException(
            status_code=422,
            detail={
                "code": "UNREADABLE_VIDEO",
                "message": "មិនអាចអានរយៈពេលវីដេអូនេះបានទេ។ សូមពិនិត្យថាវាជាឯកសារវីដេអូត្រឹមត្រូវ។",
            },
        )
    tolerance = max(5.0, expected * 0.02)
    if expected > 0 and abs(duration - expected) > tolerance and not force:
        temporary.unlink(missing_ok=True)
        raise HTTPException(
            status_code=409,
            detail={
                "code": "DURATION_MISMATCH",
                "message": (
                    f"វីដេអូនេះមានរយៈពេល {duration:.0f} វិនាទី ប៉ុន្តែគម្រោងត្រូវការ "
                    f"{expected:.0f} វិនាទី។ វាអាចជាវីដេអូខុស។ "
                    "ប្រសិនបើត្រឹមត្រូវ សូមបញ្ជាក់បង្ខំ (force)។"
                ),
                "duration": duration,
                "expected_duration": expected,
            },
        )
    os.replace(temporary, target)
    meta = _json_dict(project.get("source_meta"))
    meta["size_mb"] = target.stat().st_size / (1024 * 1024)
    updates: dict[str, Any] = {
        "source_path": target.name,
        "source_meta": meta,
        "error": None,
    }
    if expected <= 0:
        updates["duration"] = round(duration, 3)
    if project.get("status") in {"exported", "failed"}:
        updates["status"] = "ready"
        updates["export_path"] = None
    db.update_project(project_id, **updates)
    background = folder / "audio" / "background.wav"
    background_present = background.is_file() and background.stat().st_size > 0
    return {
        "ok": True,
        "source_path": target.name,
        "duration": duration,
        "expected_duration": expected or duration,
        "background_present": background_present,
        "background_needed": not background_present,
        "next_step_km": (
            "បានភ្ជាប់វីដេអូដើមឡើងវិញ។ សំឡេងផ្ទៃខាងក្រោយនៅមាន — "
            "អាចបង្កើតសំឡេងដែលខ្វះ រួចនាំចេញបាន។"
            if background_present
            else "បានភ្ជាប់វីដេអូដើមឡើងវិញ។ នៅខ្វះសំឡេងផ្ទៃខាងក្រោយ — "
            "សូមចុចបង្កើតសំឡេងផ្ទៃខាងក្រោយឡើងវិញ (Separate) មុននាំចេញ។"
        ),
    }


@app.post("/api/projects/{project_id}/regenerate-background")
async def regenerate_background(project_id: str) -> dict[str, Any]:
    """Re-run ONLY the Separate stage to rebuild audio/background.wav."""
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    if jobs.is_running(project_id):
        raise HTTPException(
            status_code=409, detail="គម្រោងកំពុងដំណើរការ សូមរង់ចាំឱ្យចប់សិន"
        )
    source = _source_file(project)
    if source is None:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "SOURCE_MISSING",
                "message": "រកមិនឃើញវីដេអូដើមទេ។ សូមភ្ជាប់វីដេអូដើមឡើងវិញជាមុនសិន។",
            },
        )
    with _RECOVERY_LOCK:
        existing = _RECOVERY_JOBS.get(project_id) or {}
        if existing.get("status") == "running":
            return {"ok": True, "status": "already-running"}
        _RECOVERY_JOBS[project_id] = {
            "status": "running", "phase": "separate", "error_km": None,
        }

    async def _run() -> None:
        from pipeline import separate as separate_pipeline

        async def _report(pct: float, **kwargs: Any) -> None:
            with _RECOVERY_LOCK:
                job = _RECOVERY_JOBS.get(project_id)
                if job is not None:
                    job["separate_pct"] = round(float(pct), 1)

        try:
            fresh = db.get_project(project_id) or project
            await separate_pipeline.run(fresh, _report)
            background = project_dir(project_id) / "audio" / "background.wav"
            ok = background.is_file() and background.stat().st_size > 0
            with _RECOVERY_LOCK:
                _RECOVERY_JOBS[project_id].update(
                    status="done" if ok else "failed",
                    phase="separate_done" if ok else "separate_failed",
                    background_present=ok,
                    error_km=None if ok else "ការបំបែកសំឡេងមិនបានបង្កើតសំឡេងផ្ទៃខាងក្រោយទេ។ សូមមើល log ក្នុង backend terminal។",
                )
        except Exception as exc:
            LOGGER.exception("Background regeneration failed for %s", project_id)
            with _RECOVERY_LOCK:
                _RECOVERY_JOBS[project_id].update(
                    status="failed", phase="separate_failed",
                    error_km=f"ការបង្កើតសំឡេងផ្ទៃខាងក្រោយឡើងវិញបរាជ័យ៖ {exc}",
                )

    task = asyncio.create_task(_run())
    with _RECOVERY_LOCK:
        _RECOVERY_JOBS[project_id]["_task"] = task
    return {"ok": True, "status": "started"}


@app.get("/api/projects/{project_id}/chunks")
def project_chunks(project_id: str) -> dict[str, Any]:
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    return {"chunks": db.get_chunks(project_id), "job_state": db.get_job_state(project_id)}


class TTSBody(BaseModel):
    voice: str | None = None
    preset: str | None = None


@app.post("/api/segments/{segment_id}/tts")
async def segment_tts(segment_id: int, body: TTSBody | None = None) -> dict[str, Any]:
    segment = db.get_segment(segment_id)
    if not segment:
        raise HTTPException(status_code=404, detail="រកមិនឃើញប្រយោគ")
    settings = db.get_settings()
    speaker = db.get_speaker(segment.get("speaker_id") or "") or {}
    voice = (body.voice if body else None) or _voice_for_speaker(speaker, settings)
    preset = (body.preset if body else None) or speaker.get("preset") or "adult"
    try:
        path, duration = await synthesize_one(
            segment["project_id"], segment, voice, preset, settings
        )
    except TTSError as exc:
        # The raw error may contain a websocket URL with ephemeral tokens,
        # so never surface it: map it through the same safe Khmer mapping
        # the TTS stage uses.
        LOGGER.exception("Segment TTS failed for segment %s", segment_id)
        safe = _safe_tts_error(exc)
        raise HTTPException(status_code=502, detail=str(safe)) from exc
    except Exception as exc:
        LOGGER.exception("Segment TTS failed for segment %s", segment_id)
        raise HTTPException(
            status_code=502,
            detail="ការបង្កើតសំឡេងបរាជ័យ។ សូមពិនិត្យអ៊ីនធឺណិត និង Edge TTS រួចព្យាយាមម្ដងទៀត។",
        ) from exc
    if not path:
        raise HTTPException(status_code=502, detail="មិនអាចបង្កើតសំឡេងបានទេ")
    db.update_segment(
        segment_id,
        tts_path=path,
        tts_duration=duration,
        tts_status="ready",
    )
    slot = max(0.5, float(segment["end"]) - float(segment["start"]))
    if duration and duration > slot * 1.3:
        db.add_flag(segment_id, segment["project_id"], "too_long", f"{duration:.1f}s > {slot:.1f}s")
    return decorate_segment(db.get_segment(segment_id))  # type: ignore[return-value]


# --------------------------------------------------------------------------- #
# Speakers
# --------------------------------------------------------------------------- #
class SpeakerBody(BaseModel):
    label: str | None = None
    voice: str | None = None
    preset: str | None = None
    gender: str | None = None
    age_group: str | None = None


@app.patch("/api/speakers/{speaker_id}")
def patch_speaker(speaker_id: str, body: SpeakerBody) -> dict[str, Any]:
    speaker = db.get_speaker(speaker_id)
    if not speaker:
        raise HTTPException(status_code=404, detail="រកមិនឃើញតួអង្គ")
    fields = {k: v for k, v in body.model_dump().items() if v is not None}
    if body.gender is not None and body.gender not in {"female", "male", "unknown"}:
        raise HTTPException(
            status_code=422, detail="Gender must be female, male, or unknown."
        )
    settings = db.get_settings()
    voices = {
        settings.get("tts_voice_female", "km-KH-SreymomNeural"): "female",
        settings.get("tts_voice_male", "km-KH-PisethNeural"): "male",
    }
    if body.voice and body.gender in {"female", "male"}:
        if voices.get(body.voice) != body.gender:
            raise HTTPException(
                status_code=422,
                detail="Selected Khmer voice must match the speaker's gender.",
            )
    elif body.gender == "female":
        fields["voice"] = settings.get(
            "tts_voice_female", "km-KH-SreymomNeural"
        )
    elif body.gender == "male":
        fields["voice"] = settings.get(
            "tts_voice_male", "km-KH-PisethNeural"
        )
    elif body.voice:
        fields["gender"] = voices.get(body.voice, "unknown")
    changed = any(
        speaker.get(key) != value
        for key, value in fields.items()
        if key in {"voice", "preset", "gender"}
    )
    db.update_speaker(speaker_id, **fields)
    if changed:
        for segment in db.get_segments(speaker["project_id"]):
            if segment.get("speaker_id") == speaker_id:
                db.clear_segment_flags(segment["id"])
                db.update_segment(
                    segment["id"],
                    tts_path=None,
                    tts_duration=None,
                    tts_status="pending",
                )
    updated = db.get_speaker(speaker_id)
    updated["sample_url"] = media_url(updated.get("sample_path"))  # type: ignore[index]
    return updated  # type: ignore[return-value]


@app.post("/api/speakers/{speaker_id}/preview")
async def preview_speaker(speaker_id: str, body: SpeakerBody | None = None) -> dict[str, Any]:
    speaker = db.get_speaker(speaker_id)
    if not speaker:
        raise HTTPException(status_code=404, detail="រកមិនឃើញតួអង្គ")
    settings = db.get_settings()
    voice = (body.voice if body else None) or _voice_for_speaker(speaker, settings)
    preset = (body.preset if body else None) or speaker.get("preset") or "adult"
    out_dir = preview_dir(speaker["project_id"])
    params = PRESET_PARAMS.get(preset, PRESET_PARAMS["adult"])
    provider = "demo"
    path = out_dir / f"preview_{voice}_{preset}.mp3"
    if tts_edge.available():
        ok = await tts_edge.synthesize(
            PREVIEW_TEXT, voice, path, rate=params["rate"], pitch=params["pitch"], timeout=config.TTS_EDGE_CALL_TIMEOUT_SECONDS
        )
        if ok:
            provider = "edge"
    if provider == "demo":
        if not config.DEMO_ENABLED:
            raise HTTPException(
                status_code=502,
                detail="មិនអាចបង្កើតសំឡេងសាកល្បងបានទេ៖ edge-tts មិនអាចភ្ជាប់បាន។",
            )
        path = out_dir / f"preview_{voice}_{preset}.wav"
        make_demo_tone(path, duration=3.2, voice=voice)
    rel = project_media_ref(speaker["project_id"], path)
    db.update_speaker(speaker_id, sample_path=rel, voice=voice, preset=preset)
    return {
        "url": media_url(rel),
        "provider": provider,
        "voice": voice,
        "preset": preset,
        "text": PREVIEW_TEXT,
    }


# --------------------------------------------------------------------------- #
# Glossary
# --------------------------------------------------------------------------- #
class GlossaryEntry(BaseModel):
    term: str
    translation: str


class GlossaryBody(BaseModel):
    entries: list[GlossaryEntry]


@app.get("/api/projects/{project_id}/glossary")
def get_glossary(project_id: str) -> dict[str, Any]:
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    return {"entries": db.get_glossary(project_id)}


@app.put("/api/projects/{project_id}/glossary")
def put_glossary(project_id: str, body: GlossaryBody) -> dict[str, Any]:
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    entries = [e.model_dump() for e in body.entries]
    return {"entries": db.set_glossary(project_id, entries)}


# --------------------------------------------------------------------------- #
# Export
# --------------------------------------------------------------------------- #
class ExportBody(BaseModel):
    format: str = "bundle"
    burn_subtitles: bool = False
    chinese_subtitles: bool = False
    quality: str = "original"
    original_volume: float = 0.12
    include_source: bool = False
    override_coverage: bool = False
    auto_fix: bool = True
    subtitle_placement: str = "bottom"
    cover_original: bool = False
    cover_mode: str = "blur"
    subtitle_region: list[float] | None = None
    caption_font: str = "Noto Sans Khmer"
    caption_size: int = 24
    caption_color: str = "#ffffff"
    logo_data: str = ""
    creator_credit: str = ""
    creator_position: str = "bottom"
    creator_animation: str = "aurora"
    creator_background: str = "#05080c"
    creator_background_style: str = "glass"
    creator_text_color: str = "#ffffff"
    creator_opacity: int = 72
    creator_text_size: int = 22
    creator_text_align: str = "left"
    creator_font: str = "Noto Sans Khmer"
    creator_letter_spacing: float = 0
    creator_outline: bool = False
    creator_outline_color: str = "#000000"
    creator_mode: str = "logo_text"
    creator_logo_size: float = 1.0
    creator_logo_shape: str = "circle"
    creator_logo_position: str = "left"
    creator_badge_width: float = 54
    creator_badge_height: float = 10
    creator_x: float = 70
    creator_y: float = 81
    creator_border_enabled: bool = True
    creator_border_style: str = "solid"
    creator_border_color: str = "#22d3ee"
    creator_border_width: int = 2
    creator_animation_speed: float = 1.0
    creator_direction: str = "cw"
    creator_tail_length: int = 2
    creator_glow: int = 60
    creator_safe_zone: bool = False
    creator_timing_mode: str = "whole"
    creator_start: float = 0
    creator_end: float | None = None
    frame_ratio: str = "source"
    video_fit: str = "contain"
    video_zoom: float = 1.0


CREATOR_ANIMATION_STYLES: dict[str, tuple[float, list[str], int, bool, bool]] = {
    # period, light palette, trail length, reverse direction, opposite light
    "aurora": (2.4, ["#34d399", "#22d3ee"], 1, False, False),
    "cyber": (1.25, ["#22d3ee", "#a78bfa"], 1, False, True),
    "fire": (0.85, ["#fb923c", "#fb7185", "#fbbf24"], 3, False, False),
    "gold": (3.2, ["#fbbf24", "#f97316"], 2, True, False),
    "rose": (2.0, ["#fb7185", "#e879f9"], 4, False, True),
    "ocean": (2.8, ["#38bdf8", "#2dd4bf"], 3, True, False),
    "violet": (1.45, ["#a78bfa", "#ec4899"], 1, False, True),
    "lime": (0.95, ["#a3e635", "#22c55e"], 1, True, False),
    "rainbow": (1.6, ["#f472b6", "#fbbf24", "#a3e635", "#34d399", "#22d3ee", "#a78bfa", "#f472b6", "#f97316"], 2, False, False),
    "ice": (3.6, ["#67e8f9", "#e0f2fe"], 1, False, True),
    "prism": (1.9, ["#a78bfa", "#22d3ee", "#f0abfc", "#fbbf24", "#a78bfa"], 2, False, True),
}


def _creator_badge_geometry(x_pct: float, y_pct: float, width_pct: float, height_pct: float, safe_zone: bool) -> tuple[float, float, float, float]:
    width = max(20.0, min(90.0, width_pct))
    height = max(5.0, min(24.0, height_pct))
    x_min = max(width / 2, 39.0 if safe_zone else 0.0)
    x_max = min(100 - width / 2, 61.0 if safe_zone else 100.0)
    y_min = max(height / 2, 10.0 if safe_zone else 0.0)
    y_max = min(100 - height / 2, 74.0 if safe_zone else 100.0)
    x = max(x_min, min(x_max, x_pct))
    y = max(y_min, min(y_max, y_pct))
    return x, y, width, height


def _creator_badge_filters(position: str, animation: str, background: str, opacity: int, x_pct: float, y_pct: float, speed: float, border_enabled: bool, border_style: str, border_color: str, border_width: int, direction: str, tail_length: int, glow: int, timing_mode: str, start: float, end: float | None, safe_zone: bool, badge_width_pct: float = 54, badge_height_pct: float = 10, background_opacity: int | None = None) -> list[str]:
    """Draw a creator badge with a selected colored light trail moving around its border."""
    period, palette, trail, reverse, opposite = CREATOR_ANIMATION_STYLES.get(animation, CREATOR_ANIMATION_STYLES["aurora"])
    trail = max(1, min(6, tail_length or trail))
    reverse = direction == "ccw"
    period = period / max(0.25, min(3.0, speed))
    _ = position  # x/y are the authoritative, drag-adjustable position controls.
    x, y_center, width, height = _creator_badge_geometry(x_pct, y_pct, badge_width_pct, badge_height_pct, safe_zone)
    bg_opacity = opacity if background_opacity is None else max(0, min(100, background_opacity))
    box_y = f"ih*{y_center / 100:.4f}-ih*{height / 200:.4f}"
    y = box_y
    width_expr = f"iw*{width / 100:.4f}"
    height_expr = f"ih*{height / 100:.4f}"
    half_width = f"iw*{width / 200:.4f}"
    half_height = f"ih*{height / 200:.4f}"
    box_x = f"iw*{x / 100:.4f}-iw*{width / 200:.4f}"
    middle_x = f"{box_x}+iw*{width / 200:.4f}"
    right_x = f"{box_x}+{width_expr}-3"
    bottom_y = f"{y}+{height_expr}-3"
    geoms = [
        (box_x, y, half_width, "3"),
        (middle_x, y, half_width, "3"),
        (right_x, y, "3", half_height),
        (right_x, f"{y}+{half_height}", "3", half_height),
        (middle_x, bottom_y, half_width, "3"),
        (box_x, bottom_y, half_width, "3"),
        (box_x, f"{y}+{half_height}", "3", half_height),
        (box_x, y, "3", "ih*0.05"),
    ]
    active = ""
    timing_expression = None
    if timing_mode == "range":
        timing_expression = f"between(t,{max(0, start):.3f},{max(start, end):.3f})" if end is not None else f"gte(t,{max(0, start):.3f})"
        active = f":enable='{timing_expression}'"
    filters = [f"drawbox=x={box_x}:y={y}:w={width_expr}:h={height_expr}:color={background}@{bg_opacity / 100:.2f}:t=fill{active}"]
    border_visible = border_width > 0 and border_style != "none"
    if border_visible and border_style != "dashed":
        filters.append(f"drawbox=x={box_x}:y={y}:w={width_expr}:h={height_expr}:color={border_color}@{0.48 * opacity / 100:.3f}:t={max(1, border_width)}{active}")
        if border_style == "double":
            filters.append(f"drawbox=x={box_x}+5:y={y}+5:w=iw*0.54-10:h=ih*0.10-10:color={border_color}@0.42:t=1{active}")
    step = period / len(geoms)
    phase = f"mod({period:.3f}-mod(t,{period:.3f}),{period:.3f})" if reverse else f"mod(t,{period:.3f})"

    def segment_window(segment_index: int) -> str:
        start = ((segment_index - trail + 1) % len(geoms)) * step
        end = ((segment_index + 1) % len(geoms)) * step
        if start < end:
            return f"between({phase},{start:.3f},{end:.3f})"
        return f"(gte({phase},{start:.3f})+lt({phase},{end:.3f}))"

    for index, (x, box_y, width, height) in enumerate(geoms):
        color = border_color if animation not in {"rainbow", "prism"} else palette[index % len(palette)]
        windows = [segment_window(index)]
        if opposite:
            windows.append(segment_window((index + len(geoms) // 2) % len(geoms)))
        enable = "+".join(windows)
        if border_visible and border_enabled:
            if timing_expression:
                enable = f"and(({enable}),({timing_expression}))"
            border_active = f":enable='{enable}'"
            glow_alpha = max(0.0, min(100, glow)) / 100 * 0.58
            filters.append(f"drawbox=x={x}:y={box_y}:w={width}:h={height}:color={color}@{glow_alpha:.2f}:t={border_width + 6}{border_active}")
            filters.append(f"drawbox=x={x}:y={box_y}:w={width}:h={height}:color={color}@{opacity / 100:.3f}:t={border_width}{border_active}")
        elif border_visible and border_style == "dashed":
            filters.append(f"drawbox=x={x}:y={box_y}:w={width}:h={height}:color={border_color}@{opacity / 100:.3f}:t={border_width}{active}")
    return filters


def _source_file(project: dict) -> Path | None:
    rel = project.get("source_path")
    if not rel:
        return None
    path = project_dir(project["id"]) / rel
    return path if path.exists() else None


def _video_frame_filters(body: ExportBody) -> list[str]:
    """Build a centered frame crop/pad and zoom for the selected export canvas."""
    ratios = {"16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1.0, "4:5": 4 / 5}
    ratio = ratios.get(body.frame_ratio)
    zoom = min(2.0, max(0.5, float(body.video_zoom)))
    filters: list[str] = []

    if ratio is not None and body.video_fit == "cover":
        filters.append(
            "crop=w='trunc(min(iw,ih*{ratio})/{zoom}/2)*2':"
            "h='trunc(min(ih,iw/{ratio})/{zoom}/2)*2':"
            "x='(iw-ow)/2':y='(ih-oh)/2'".format(ratio=ratio, zoom=zoom)
        )
    elif ratio is not None:
        filters.append(
            "pad=w='2*ceil(max(iw,ih*{ratio})/2)':"
            "h='2*ceil(max(ih,iw/{ratio})/2)':"
            "x='(ow-iw)/2':y='(oh-ih)/2':color=black".format(ratio=ratio)
        )

    if zoom > 1.001:
        filters.extend(
            [
                f"scale=w='trunc(iw*{zoom:.4f}/2)*2':h='trunc(ih*{zoom:.4f}/2)*2'",
                f"crop=w='trunc(iw/{zoom:.4f}/2)*2':h='trunc(ih/{zoom:.4f}/2)*2':x='(iw-ow)/2':y='(ih-oh)/2'",
            ]
        )
    elif zoom < 0.999:
        filters.extend(
            [
                f"scale=w='trunc(iw*{zoom:.4f}/2)*2':h='trunc(ih*{zoom:.4f}/2)*2'",
                f"pad=w='trunc(iw/{zoom:.4f}/2)*2':h='trunc(ih/{zoom:.4f}/2)*2':x='(ow-iw)/2':y='(oh-ih)/2':color=black",
            ]
        )
    return filters


def _ff_escape(path: Path) -> str:
    return str(path).replace("\\", "/").replace(":", "\\:")


def _khmer_drawtext_font() -> str:
    candidates = [
        Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / "KhmerOS.ttf",
        Path("/usr/share/fonts/truetype/noto/NotoSansKhmer-Regular.ttf"),
        Path("/usr/share/fonts/truetype/khmeros/KhmerOS.ttf"),
    ]
    for font_path in candidates:
        if font_path.is_file():
            return f"fontfile='{_ff_escape(font_path)}'"
    return "font='Noto Sans Khmer'"


def _ff_filter_escape(path: Path) -> str:
    return _ff_escape(path).replace("'", "\\'")


def _atempo_filter(speed: float) -> str | None:
    if not math.isfinite(speed) or speed <= 1.0:
        return None
    filters = []
    while speed > 2.0:
        filters.append("atempo=2.0")
        speed /= 2.0
    filters.append(f"atempo={speed:.6f}")
    return ",".join(filters)


def _tts_duration_fits(segment: dict, duration: float | None) -> bool:
    if duration is None or not math.isfinite(float(duration)) or float(duration) <= 0:
        return False
    return float(duration) <= _slot_duration(segment) * MAX_STRETCH + 0.02


def _filter_complex_file_option(ffmpeg: str) -> str:
    version = subprocess.run(
        [ffmpeg, "-version"], capture_output=True, text=True, timeout=10
    )
    if version.returncode != 0:
        raise RuntimeError("Could not determine the installed FFmpeg version.")
    output = version.stdout or version.stderr
    match = re.search(r"\bffmpeg version\s+(\d+)", output, re.IGNORECASE)
    if not match:
        raise RuntimeError("Could not parse the installed FFmpeg version.")
    return "-/filter_complex" if int(match.group(1)) >= 8 else "-filter_complex_script"


def _speech_windows(clips: list[tuple[dict, Path]]) -> dict[int, float]:
    """Timeline available to each line before the next line starts."""
    starts = sorted({float(segment["start"]) for segment, _ in clips})
    windows: dict[int, float] = {}
    for segment, _ in clips:
        start = float(segment["start"])
        slot = max(0.5, float(segment["end"]) - start)
        position = bisect.bisect_right(starts, start)
        following = starts[position] if position < len(starts) else None
        windows[segment["idx"]] = max(
            slot, following - start if following is not None else slot
        )
    return windows


def _export_error_message(exc: BaseException) -> tuple[int, str]:
    """Map an export failure to (HTTP status, Khmer message for the UI).

    Known render failures get a clear Khmer explanation instead of a bare
    HTTP 500; anything unknown keeps its (truncated) message so the cause
    is still visible. Callers must log the full traceback with
    LOGGER.exception before using this — this helper only shapes the reply.
    """
    if isinstance(exc, HTTPException):
        return exc.status_code, str(exc.detail)
    text = (str(exc) or type(exc).__name__).strip()
    lowered = text.lower()
    # "source video" must be checked before the generic FFmpeg branch: the
    # missing-FFmpeg/source message itself contains the word "ffmpeg".
    if "source video" in lowered:
        return 503, "មិនអាចនាំចេញ MP4 បានទេ ព្រោះរកមិនឃើញ FFmpeg ឬឯកសារវីដេអូដើម។ សូមពិនិត្យការដំឡើង FFmpeg និងឯកសារវីដេអូដើម។"
    if (
        "ffmpeg" in lowered
        or "mp4 rendering failed" in lowered
        or "audio mixing" in lowered
        or "mixed khmer audio" in lowered
        or "audio chunk" in lowered
    ):
        return 502, "FFmpeg នាំចេញវីដេអូមិនបានសម្រេច។ សូមមើល log ក្នុង backend terminal រួចព្យាយាមម្ដងទៀត។"
    if (
        "khmer audio" in lowered
        or "no khmer dialogue audio" in lowered
        or "could not measure synthesized audio" in lowered
    ):
        return 409, "នៅមានប្រយោគខ្វះសំឡេងខ្មែរ។ សូមបើក Editor ហើយបង្កើត TTS ឡើងវិញ មុននាំចេញវីដេអូ។"
    if "valid duration" in lowered:
        return 409, "មិនអាចកំណត់រយៈពេលវីដេអូបានទេ។ សូមពិនិត្យឯកសារវីដេអូដើម។"
    if isinstance(exc, OSError):
        return 500, "មិនអាចសរសេរឯកសារនាំចេញបានទេ។ សូមពិនិត្យទំហំ disk និងសិទ្ធិសរសេរឯកសារ។"
    if text:
        return 500, f"ការនាំចេញបរាជ័យ៖ {text[:200]}"
    return 500, "ការនាំចេញបរាជ័យដោយមិនដឹងមូលហេតុ។ សូមមើល log ក្នុង backend terminal។"


def _is_finite_number(value: Any) -> bool:
    """True when a segment timestamp is a real finite number."""
    try:
        return math.isfinite(float(value))
    except (TypeError, ValueError):
        return False


def _safe_int(value: Any) -> int:
    """Best-effort int for a database idx; never raises."""
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _render_audio_track(
    ffmpeg: str,
    clips: list[tuple[dict, Path]],
    background: Path | None,
    duration: float,
    background_volume: float,
    work_dir: Path,
) -> Path:
    chunk_dir = work_dir / "audio_chunks"
    chunk_dir.mkdir(parents=True, exist_ok=True)
    graph_option = _filter_complex_file_option(ffmpeg)
    chunk_paths = []
    chunk_count = math.ceil(duration / RENDER_CHUNK_SECONDS)
    volume = max(0.0, min(1.0, background_volume))
    windows = _speech_windows(clips)
    # Measure any missing clip duration once here, not once per audio
    # chunk the clip spans (a clip can span many 60s chunks).
    for segment, path in clips:
        if not segment.get("tts_duration"):
            measured = media.clip_duration(path)
            if measured:
                segment["tts_duration"] = measured

    for chunk_index in range(chunk_count):
        chunk_start = chunk_index * RENDER_CHUNK_SECONDS
        chunk_duration = min(RENDER_CHUNK_SECONDS, duration - chunk_start)
        chunk_end = chunk_start + chunk_duration
        chunk_clips = [
            (segment, path)
            for segment, path in clips
            if float(segment["start"]) < chunk_end
            and float(segment["end"]) > chunk_start
        ]
        graph_path = chunk_dir / f"filter_{chunk_index:05d}.txt"
        chunk_path = chunk_dir / f"audio_{chunk_index:05d}.wav"
        args = [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", graph_option, str(graph_path)]
        parts = []

        if background:
            args.extend(
                [
                    "-ss",
                    f"{chunk_start:.6f}",
                    "-t",
                    f"{chunk_duration:.6f}",
                    "-i",
                    str(background),
                ]
            )
            parts.append(
                "[0:a]"
                f"atrim=duration={chunk_duration:.6f},"
                "asetpts=PTS-STARTPTS,"
                f"volume={volume:.6f},"
                "aformat=sample_fmts=fltp:channel_layouts=stereo[bg]"
            )
        else:
            parts.append(
                "anullsrc=r=44100:cl=stereo,"
                f"atrim=duration={chunk_duration:.6f},"
                "asetpts=PTS-STARTPTS[bg]"
            )

        mix_inputs = ["[bg]"]
        input_index = 1 if background else 0
        for segment, path in chunk_clips:
            segment_start = float(segment["start"])
            segment_end = float(segment["end"])
            slot = max(0.5, segment_end - segment_start)
            tts_duration = segment.get("tts_duration")
            if not tts_duration or float(tts_duration) <= 0:
                raise RuntimeError(
                    f"Could not measure synthesized audio for segment {segment['idx'] + 1}."
                )
            window = windows.get(segment["idx"], slot)
            required = float(tts_duration) / window if window > 0 else 1.0
            speed = min(MAX_STRETCH, max(1.0, required))
            if required > MAX_STRETCH + 1e-6:
                LOGGER.warning(
                    "Segment %d speech needs %.2fx but is capped at %.2fx; the "
                    "full line is kept instead of cutting the ending.",
                    segment["idx"] + 1,
                    required,
                    MAX_STRETCH,
                )
            fitted = float(tts_duration) / speed if speed > 0 else float(tts_duration)
            # Keep every syllable: only trim at chunk boundaries, where the
            # following chunk resumes the line from the same source position.
            limit = min(max(window, fitted), chunk_end - segment_start)

            source_start = max(0.0, chunk_start - segment_start)
            source_end = limit
            overlap = source_end - source_start
            if overlap <= 0:
                continue
            delay = int(max(0.0, segment_start - chunk_start) * 1000)
            filters = []
            tempo = _atempo_filter(speed)
            if tempo:
                filters.append(tempo)
            filters.extend(
                [
                    f"atrim=start={source_start:.6f}:duration={overlap:.6f}",
                    "asetpts=PTS-STARTPTS",
                    f"adelay={delay}|{delay}",
                    "aformat=sample_fmts=fltp:channel_layouts=stereo",
                ]
            )
            args.extend(["-i", str(path)])
            label = f"speech{input_index}"
            parts.append(f"[{input_index}:a]{','.join(filters)}[{label}]")
            mix_inputs.append(f"[{label}]")
            input_index += 1

        if len(mix_inputs) == 1:
            parts.append("[bg]anull[mix]")
        else:
            parts.append(
                f"{''.join(mix_inputs)}"
                f"amix=inputs={len(mix_inputs)}:duration=first:"
                "dropout_transition=0:normalize=0,"
                f"atrim=duration={chunk_duration:.6f}[mix]"
            )
        graph_path.write_text(";".join(parts), encoding="utf-8")
        args.extend(
            [
                "-map",
                "[mix]",
                "-t",
                f"{chunk_duration:.6f}",
                "-c:a",
                "pcm_s16le",
                "-ar",
                str(RENDER_AUDIO_RATE),
                "-ac",
                "2",
                str(chunk_path),
            ]
        )
        try:
            subprocess.run(args, capture_output=True, timeout=300, check=True)
        except subprocess.CalledProcessError as exc:
            stderr = exc.stderr.decode(errors="replace") if isinstance(exc.stderr, bytes) else exc.stderr
            raise RuntimeError(
                f"Audio mixing failed in chunk {chunk_index + 1}/{chunk_count}: "
                f"{(stderr or '').strip()[-2000:]}"
            ) from exc
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise RuntimeError(
                f"Audio mixing timed out or could not start in chunk "
                f"{chunk_index + 1}/{chunk_count}: {exc}"
            ) from exc
        if not chunk_path.is_file() or chunk_path.stat().st_size <= 44:
            raise RuntimeError(
                f"Audio mixing produced an empty chunk {chunk_index + 1}/{chunk_count}."
            )
        chunk_paths.append(chunk_path)
        LOGGER.info("Rendered dub audio chunk %d/%d", chunk_index + 1, chunk_count)

    audio_track = work_dir / "dub_audio.wav"
    try:
        with wave.open(str(audio_track), "wb") as target:
            target.setnchannels(2)
            target.setsampwidth(2)
            target.setframerate(RENDER_AUDIO_RATE)
            for chunk_path in chunk_paths:
                with wave.open(str(chunk_path), "rb") as chunk:
                    if (
                        chunk.getnchannels() != 2
                        or chunk.getsampwidth() != 2
                        or chunk.getframerate() != RENDER_AUDIO_RATE
                    ):
                        raise RuntimeError(
                            f"Audio chunk has an unexpected format: {chunk_path.name}."
                        )
                    while frames := chunk.readframes(RENDER_AUDIO_RATE * 10):
                        target.writeframesraw(frames)
    except (OSError, wave.Error) as exc:
        raise RuntimeError(f"Could not assemble the mixed Khmer audio track: {exc}") from exc
    if not audio_track.is_file() or audio_track.stat().st_size <= 44:
        raise RuntimeError("The mixed Khmer audio track is empty.")
    return audio_track


_VIDEO_ENCODER_CACHE: dict[str, list[str]] = {}


def _has_nvidia_gpu() -> bool:
    """True when nvidia-smi reports at least one GPU (NVENC candidate)."""
    try:
        proc = subprocess.run(
            ["nvidia-smi", "-L"], capture_output=True, text=True, timeout=5
        )
        return proc.returncode == 0 and bool((proc.stdout or "").strip())
    except Exception:
        return False


def _video_encoder_args(ffmpeg: str) -> list[str]:
    """Video encoder args for re-encode exports (cached per ffmpeg binary).

    config.RENDER_HWACCEL="auto" uses h264_nvenc when the ffmpeg build
    offers it AND an NVIDIA GPU is present, else libx264 -preset veryfast.
    "nvenc" forces NVENC when the build offers it (GPU check still applies
    under "auto" only); anything else always uses libx264. Stream-copy
    (no video filter / no re-encode) is decided by the caller and untouched.
    """
    cached = _VIDEO_ENCODER_CACHE.get(ffmpeg)
    if cached is not None:
        return list(cached)
    libx264 = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"]
    args = libx264
    if config.RENDER_HWACCEL in {"auto", "nvenc"}:
        try:
            encoders = subprocess.run(
                [ffmpeg, "-hide_banner", "-encoders"],
                capture_output=True, text=True, timeout=15,
            )
            has_nvenc = "h264_nvenc" in (encoders.stdout or "")
        except Exception:
            has_nvenc = False
        if has_nvenc and (
            config.RENDER_HWACCEL == "nvenc" or _has_nvidia_gpu()
        ):
            args = ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "20"]
    _VIDEO_ENCODER_CACHE[ffmpeg] = args
    return list(args)


def _render_mp4(project: dict, segments: list[dict], body: ExportBody) -> Path:
    ffmpeg = ffmpeg_path()
    source = _source_file(project)
    if not ffmpeg or not source:
        raise HTTPException(
            status_code=503,
            detail="មិនអាចនាំចេញ MP4 បានទេ ព្រោះរកមិនឃើញ FFmpeg ឬឯកសារវីដេអូដើម។ សូមពិនិត្យការដំឡើង FFmpeg និងឯកសារវីដេអូដើម។",
        )
    clips = []
    for segment in segments:
        if segment.get("non_dialogue"):
            continue
        # Same rule as the missing-audio pre-check in _export_project: a
        # segment with no Khmer text has no audio to render and is skipped,
        # so an empty line can never crash the whole MP4 render.
        if not (segment.get("text_km_final") or "").strip():
            continue
        try:
            segment_start = float(segment.get("start"))
            segment_end = float(segment.get("end"))
        except (TypeError, ValueError):
            raise HTTPException(
                status_code=409,
                detail=f"ប្រយោគទី {segment.get('idx', 0) + 1} មិនមានពេលវេលាចាប់ផ្តើម/បញ្ចប់ត្រឹមត្រូវ។ សូមពិនិត្យប្រយោគនោះក្នុង Editor។",
            ) from None
        if not (math.isfinite(segment_start) and math.isfinite(segment_end)):
            raise HTTPException(
                status_code=409,
                detail=f"ប្រយោគទី {segment.get('idx', 0) + 1} មិនមានពេលវេលាចាប់ផ្តើម/បញ្ចប់ត្រឹមត្រូវ។ សូមពិនិត្យប្រយោគនោះក្នុង Editor។",
            )
        if not segment.get("tts_path") and _voice_file_present(project["id"], segment) is None:
            raise HTTPException(
                status_code=409,
                detail=f"ប្រយោគទី {segment['idx'] + 1} ខ្វះសំឡេងខ្មែរ។ សូមបើក Editor ហើយបង្កើត TTS ឡើងវិញ មុននាំចេញវីដេអូ។",
            )
        clip = _voice_file_present(project["id"], segment)
        if clip is None or not _clip_has_voice(clip):
            raise HTTPException(
                status_code=409,
                detail=f"សំឡេងខ្មែរសម្រាប់ប្រយោគទី {segment['idx'] + 1} មិនមាន ឬស្ងាត់។ សូមបើក Editor ហើយបង្កើត TTS ឡើងវិញ មុននាំចេញវីដេអូ។",
            )
        clips.append((segment, clip))
    if not clips:
        raise HTTPException(
            status_code=409,
            detail="មិនមានសំឡេងខ្មែរសម្រាប់នាំចេញវីដេអូទេ។ សូមបង្កើត TTS សម្រាប់ប្រយោគជាមុនសិន។",
        )

    out_dir = exports_dir(project["id"])
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / "khmerdub_dub.mp4"
    has_source_audio = media.has_audio(source)
    background = project_dir(project["id"]) / "audio" / "background.wav"
    if has_source_audio and not background.is_file():
        raise HTTPException(
            status_code=409,
            detail=(
                "ការបំបែកសំឡេងសន្ទនាមិនទាន់រួចរាល់។ សូមដំណើរការជំហានបំបែកសំឡេងមុនពេលនាំចេញ; "
                "សំឡេងដើមនឹងមិនត្រូវបានលាយជាមួយសំឡេងខ្មែរទេ។"
            ),
        )
    has_background = has_source_audio and background.is_file()
    source_duration = media.probe_duration(source)
    background_duration = media.clip_duration(background) if has_background else None
    if has_background and (
        not background_duration
        or background_duration <= 0
        or (
            source_duration
            and abs(background_duration - source_duration) > 2.0
        )
    ):
        raise HTTPException(
            status_code=409,
            detail="សំឡេងផ្ទៃខាងក្រោយដែលបានបំបែកមិនត្រឹមត្រូវ ឬមិនត្រូវនឹងរយៈពេលវីដេអូទេ។",
        )
    duration = source_duration or background_duration or max(
        (
            float(segment["end"])
            for segment, _ in clips
            if _is_finite_number(segment.get("end"))
        ),
        default=0.0,
    )
    if not math.isfinite(duration) or duration <= 0:
        raise HTTPException(
            status_code=409,
            detail="មិនអាចកំណត់រយៈពេលវីដេអូបានទេ។ សូមពិនិត្យឯកសារវីដេអូដើម។",
        )

    logo_bytes = None
    if body.logo_data:
        match = re.fullmatch(r"data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)", body.logo_data)
        if not match or len(body.logo_data) > 1_500_000:
            raise HTTPException(status_code=422, detail="Logo must be a PNG, JPG, or WebP image up to 1 MB.")
        try:
            logo_bytes = base64.b64decode(match.group(2), validate=True)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="The logo image could not be read.") from exc
        if len(logo_bytes) > 1024 * 1024:
            raise HTTPException(status_code=422, detail="Logo image must be up to 1 MB.")

    height = {"720p": 720, "1080p": 1080}.get(body.quality)
    vf = _video_frame_filters(body)
    if height:
        vf.append(f"scale=-2:{height}")

    parts: list[str] = []
    video_filter_option = None
    region = body.subtitle_region
    region_ok = bool(
        region and len(region) == 4 and all(isinstance(v, (int, float)) for v in region)
    )
    use_complex_video = False
    vsrc = "0:v"
    if body.cover_original:
        if region_ok:
            raw = [max(0.0, float(v)) for v in region]  # type: ignore[union-attr]
            fraction = all(0.0 <= value <= 1.0 for value in raw)
            if fraction:
                fx, fy, fw, fh = raw
                x = f"iw*{fx:.5f}"
                y = f"ih*{fy:.5f}"
                w = f"iw*{max(0.01, fw):.5f}"
                h = f"ih*{max(0.01, fh):.5f}"
                overlay_x = f"W*{fx:.5f}"
                overlay_y = f"H*{fy:.5f}"
                box_x, box_y = f"iw*{fx:.5f}", f"ih*{fy:.5f}"
                box_w, box_h = f"iw*{max(0.01, fw):.5f}", f"ih*{max(0.01, fh):.5f}"
            else:
                x, y = int(raw[0]), int(raw[1])
                w, h = max(2, int(raw[2])), max(2, int(raw[3]))
                overlay_x = str(x)
                overlay_y = str(y)
                box_x, box_y, box_w, box_h = x, y, w, h
        else:
            x, y, w, h = "0", "ih*0.82", "iw", "ih*0.18"
            overlay_x, overlay_y = "0", "H*0.82"
            box_x, box_y, box_w, box_h = "0", "ih*0.82", "iw", "ih*0.18"
        if body.cover_mode == "blur":
            parts.append(
                f"[0:v]split=2[b0][b1];[b1]crop={w}:{h}:{x}:{y},boxblur=20:2[bl];"
                f"[b0][bl]overlay={overlay_x}:{overlay_y}[vbase]"
            )
            vsrc = "[vbase]"
            use_complex_video = True
        else:
            vf.append(
                f"drawbox=x={box_x}:y={box_y}:w={box_w}:h={box_h}:color=black:t=fill"
            )

    srt = exports_dir(project["id"]) / "khmerdub_km.srt"
    if body.burn_subtitles and srt.exists():
        alignment = 8 if body.subtitle_placement == "top" else 2
        font_names = {"Noto Sans Khmer", "Battambang", "Kantumruy Pro", "Hanuman"}
        font_name = body.caption_font if body.caption_font in font_names else "Noto Sans Khmer"
        caption_size = min(40, max(16, int(body.caption_size)))
        color_match = re.fullmatch(r"#([0-9a-fA-F]{6})", body.caption_color or "")
        rgb = color_match.group(1) if color_match else "FFFFFF"
        ass_color = f"&H00{rgb[4:6]}{rgb[2:4]}{rgb[0:2]}"
        vf.append(
            f"subtitles=filename='{_ff_escape(srt)}':"
            f"force_style='FontName={font_name},FontSize={caption_size},PrimaryColour={ass_color},Alignment={alignment},"
            "Outline=1,Shadow=0,MarginV=24'"
        )

    creator_credit = "\n".join(re.sub(r"[ \t]+", " ", line.strip()) for line in (body.creator_credit or "").splitlines()).strip()[:120]
    escaped_credit = creator_credit.replace("\\", "\\\\").replace(":", "\\:").replace("'", "\\'").replace(",", "\\,").replace("%", "\\%").replace("\n", "\\n")
    credit_font = _khmer_drawtext_font()
    if body.creator_font == "Poppins":
        poppins_candidates = [
            Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / "Poppins-Regular.ttf",
            Path("/usr/share/fonts/truetype/poppins/Poppins-Regular.ttf"),
        ]
        poppins_file = next((font for font in poppins_candidates if font.is_file()), None)
        if poppins_file:
            credit_font = f"fontfile='{_ff_escape(poppins_file)}'"
    if logo_bytes or creator_credit:
        bg_style = body.creator_background_style
        badge_background = "#000000" if bg_style == "black" else "#ffffff" if bg_style == "white" else body.creator_background
        badge_opacity = body.creator_opacity
        background_opacity = 0 if bg_style == "none" else body.creator_opacity
        vf.extend(_creator_badge_filters(
            body.creator_position, body.creator_animation, badge_background, badge_opacity,
            body.creator_x, body.creator_y, body.creator_animation_speed,
            body.creator_border_enabled, body.creator_border_style, body.creator_border_color,
            body.creator_border_width, body.creator_direction, body.creator_tail_length,
            body.creator_glow, body.creator_timing_mode, body.creator_start,
            body.creator_end, body.creator_safe_zone, body.creator_badge_width,
            body.creator_badge_height, background_opacity,
        ))
        use_complex_video = True
    creator_enable = ""
    if body.creator_timing_mode == "range":
        creator_enable = f":enable='between(t,{max(0, body.creator_start):.3f},{body.creator_end:.3f})'" if body.creator_end is not None else f":enable='gte(t,{max(0, body.creator_start):.3f})'"
    if use_complex_video:
        chain = ",".join(vf) if vf else "null"
        source_label = vsrc if vsrc.startswith("[") and vsrc.endswith("]") else f"[{vsrc}]"
        parts.append(f"{source_label}{chain}[vpre]")
        vmark = "[vpre]"
        badge_x, badge_y, badge_width, badge_height = _creator_badge_geometry(
            body.creator_x, body.creator_y, body.creator_badge_width,
            body.creator_badge_height, body.creator_safe_zone,
        )
        badge_left = badge_x - badge_width / 2
        badge_top = badge_y - badge_height / 2
        logo_scale = max(0.5, min(1.5, body.creator_logo_size))
        logo_width_pct = badge_width * 0.074 * logo_scale
        logo_height_pct = badge_height * 0.80 * logo_scale
        badge_padding_pct = badge_width * 0.035
        if logo_bytes:
            if body.creator_logo_position == "right" and creator_credit:
                logo_x_pct = badge_left + badge_width - badge_padding_pct - logo_width_pct
            elif body.creator_logo_position == "top" and creator_credit:
                logo_x_pct = badge_x - logo_width_pct / 2
            else:
                logo_x_pct = badge_left + badge_padding_pct
            logo_y_pct = badge_top + (badge_height - logo_height_pct) / 2
            if body.creator_logo_position == "top" and creator_credit:
                logo_y_pct = badge_top + badge_height * 0.04
            parts.append(
                f"[2:v][vpre]scale2ref=w=main_w*{logo_width_pct / 100:.5f}:h=main_h*{logo_height_pct / 100:.5f}:"
                "force_original_aspect_ratio=decrease[logo][vbase]"
            )
            parts.append(f"[logo]format=rgba,colorchannelmixer=aa={body.creator_opacity / 100:.3f}[logo_alpha]")
            logo_label = "[logo_alpha]"
            if body.creator_logo_shape in {"circle", "rounded"}:
                if body.creator_logo_shape == "circle":
                    shape_expr = "lte((X-W/2)*(X-W/2)+(Y-H/2)*(Y-H/2),(min(W,H)/2)*(min(W,H)/2))"
                else:
                    shape_expr = "lte(max(abs(X-W/2)-(W/2-min(W,H)*0.22),0)^2+max(abs(Y-H/2)-(H/2-min(W,H)*0.22),0)^2,(min(W,H)*0.22)^2)"
                parts.append(f"[logo]format=rgba,geq=a='if({shape_expr},alpha(X,Y),0)'[logo_shape]")
                logo_label = "[logo_shape]"
            parts.append(f"[vbase]{logo_label}overlay=W*{logo_x_pct / 100:.5f}:H*{logo_y_pct / 100:.5f}{creator_enable}[vmark]")
            vmark = "[vmark]"
        if creator_credit:
            text_left = badge_left + badge_padding_pct
            text_right = badge_left + badge_width - badge_padding_pct
            if logo_bytes and body.creator_logo_position == "left":
                text_left += logo_width_pct + badge_padding_pct
            elif logo_bytes and body.creator_logo_position == "right":
                text_right -= logo_width_pct + badge_padding_pct
            if body.creator_text_align == "center":
                credit_x = f"iw*{(text_left + text_right) / 200:.5f}-text_w/2"
            elif body.creator_text_align == "right":
                credit_x = f"iw*{text_right / 100:.5f}-text_w"
            else:
                credit_x = f"iw*{text_left / 100:.5f}"
            credit_center_y = badge_top + (badge_height * (0.70 if logo_bytes and body.creator_logo_position == "top" else 0.50))
            credit_y = f"ih*{credit_center_y / 100:.5f}-text_h/2"
            parts.append(
                f"{vmark}drawtext=text='{escaped_credit}':{credit_font}:fontcolor={body.creator_text_color.lstrip('#')}@{body.creator_opacity / 100:.3f}:"
                f"fontsize={body.creator_text_size}:spacing={body.creator_letter_spacing}:borderw={2 if body.creator_outline else 0}:bordercolor={body.creator_outline_color.lstrip('#')}:x={credit_x}:y={credit_y}{creator_enable}[vout]"
            )
        else:
            parts.append(f"{vmark}null[vout]")
        video_filter_option = _filter_complex_file_option(ffmpeg)
    temporary_output: Path | None = None
    try:
        with tempfile.TemporaryDirectory(
            prefix="khmerdub-render-", dir=str(out_dir)
        ) as temporary:
            work_dir = Path(temporary)
            try:
                audio_track = _render_audio_track(
                    ffmpeg,
                    clips,
                    background if has_background else None,
                    duration,
                    body.original_volume,
                    work_dir,
                )
            except RuntimeError as exc:
                LOGGER.exception("Khmer audio mixing failed for project %s", project["id"])
                raise HTTPException(
                    status_code=502,
                    detail="ការបញ្ចូលសំឡេងខ្មែរបរាជ័យ។ សូមមើល log ក្នុង backend terminal រួចព្យាយាមម្ដងទៀត។",
                ) from exc
            logo_path = None
            if logo_bytes:
                logo_path = work_dir / "creator_logo.png"
                logo_path.write_bytes(logo_bytes)
            temporary_output = work_dir / f"khmerdub-{uuid4().hex}.mp4"
            args = [ffmpeg, "-hide_banner", "-loglevel", "error", "-y"]
            if video_filter_option:
                filter_path = work_dir / "video_filter.txt"
                filter_path.write_text(";".join(parts), encoding="utf-8")
                args.extend([video_filter_option, str(filter_path)])
            args.extend(["-i", str(source), "-i", str(audio_track)])
            if logo_path:
                args.extend(["-loop", "1", "-i", str(logo_path)])
            if use_complex_video:
                args.extend(["-map", "[vout]", "-map", "1:a:0"])
            else:
                args.extend(["-map", "0:v:0", "-map", "1:a:0"])
                if vf:
                    args.extend(["-vf", ",".join(vf)])
            if use_complex_video or vf:
                args.extend(_video_encoder_args(ffmpeg))
            else:
                args.extend(["-c:v", "copy"])
            args.extend(
                [
                    "-c:a",
                    "aac",
                    "-b:a",
                    "192k",
                    "-shortest",
                    "-map_metadata",
                    "0",
                    "-movflags",
                    "+faststart",
                    str(temporary_output),
                ]
            )
            subprocess.run(args, capture_output=True, timeout=6 * 60 * 60, check=True)
            if not temporary_output.is_file() or temporary_output.stat().st_size <= 0:
                raise HTTPException(
                    status_code=502,
                    detail="FFmpeg បានបញ្ចប់ដោយមិនបានបង្កើតឯកសារ MP4 ទេ។ សូមមើល log ក្នុង backend terminal រួចព្យាយាមម្ដងទៀត។",
                )
            os.replace(temporary_output, out)
            temporary_output = None
        return out
    except subprocess.CalledProcessError as exc:
        stderr = exc.stderr.decode(errors="replace") if isinstance(exc.stderr, bytes) else exc.stderr
        LOGGER.error("MP4 render failed for project %s: %s", project["id"], stderr)
        raise HTTPException(
            status_code=502,
            detail="FFmpeg នាំចេញវីដេអូមិនបានសម្រេច។ សូមមើល log ក្នុង backend terminal រួចព្យាយាមម្ដងទៀត។",
        ) from exc
    except (OSError, subprocess.TimeoutExpired, RuntimeError) as exc:
        LOGGER.exception("MP4 render failed for project %s: %s", project["id"], exc)
        raise HTTPException(
            status_code=502,
            detail="FFmpeg នាំចេញវីដេអូមិនបានសម្រេច។ សូមមើល log ក្នុង backend terminal រួចព្យាយាមម្ដងទៀត។",
        ) from exc
    finally:
        if temporary_output and temporary_output.exists():
            temporary_output.unlink()


# ---------------------------------------------------------------------------
# Export Auto-Fix
#
# When a user presses Export with auto_fix on (the default), the export does
# not fail on the first problem it meets. Instead it diagnoses the project,
# fixes what it can fix on its own — missing voice audio (real Edge TTS),
# flagged translation lines (the same AI repair as the Repair button), and
# missing/invalid timestamps — and only then exports. If a problem cannot be
# fixed automatically, the export still stops, with a clear Khmer message
# saying exactly what is still missing and which button to press.
#
# Safety rules (never break these):
# - Never delete a segment, never invent a translation, never fake audio
#   (no demo/silent tones in a real export), never silently skip dialogue.
# - A failed auto-fix never claims success: the export still fails, with the
#   list of what is still missing.
# ---------------------------------------------------------------------------

AUTO_FIX_MAX_ATTEMPTS = 2


def _new_autofix_report() -> dict[str, Any]:
    """Empty auto-fix report, shared by the export job and the UI."""
    return {
        "problems": [],
        "fixed": [],
        "still_missing": [],
        "audio": None,
        "repair": None,
        "timestamps_fixed": 0,
        "attempts": 0,
    }


def _note(report: dict[str, Any], key: str, text: str) -> None:
    """Append a Khmer note to a report list, without duplicates."""
    items = report.setdefault(key, [])
    if text and text not in items:
        items.append(text)


def _missing_audio_segments(project_id: str, segments: list[dict]) -> list[dict]:
    """Spoken segments whose Khmer voice audio is missing or silent.

    This is the exact rule the export gate uses, so auto-fix and the gate
    can never disagree about what is missing. v3.0: "file exists" is not
    enough -- a zero-byte or silent clip counts as missing (the voice
    content check listens: >=0.1s and >= -46 dBFS), and a clip that
    exists at tts/seg_<idx>.wav counts as present even when its DB
    reference was cleared, so recovery adopts it instead of
    regenerating it. WAV checks are audioop-fast; only mp3 clips pay
    an ffmpeg probe.
    """
    missing: list[dict] = []
    for seg in segments:
        if seg.get("non_dialogue"):
            continue
        if not (seg.get("text_km_final") or "").strip():
            continue
        present = _voice_file_present(project_id, seg)
        if present is None or not _clip_has_voice(present):
            missing.append(seg)
    return missing


def _valid_time_pair(seg: dict) -> bool:
    """True when a segment has a real start/end pair (end after start)."""
    return (
        _is_finite_number(seg.get("start"))
        and _is_finite_number(seg.get("end"))
        and float(seg["end"]) > float(seg["start"]) >= 0
    )


def _autofix_timestamps(project_id: str, segments: list[dict]) -> int:
    """Fill missing/invalid start/end times from neighbouring segments.

    A bad time is repaired from the previous segment's end and the next
    segment's start; when no neighbour has a valid time, the end is estimated
    from the line length (1-8s). Valid times are never overwritten.
    Returns how many segments were fixed.
    """
    ordered = sorted(segments, key=lambda item: _safe_int(item.get("idx")))
    fixed = 0
    for position, seg in enumerate(ordered):
        if _valid_time_pair(seg):
            continue
        prev_end: float | None = None
        for prev in reversed(ordered[:position]):
            if _valid_time_pair(prev):
                prev_end = float(prev["end"])
                break
        next_start: float | None = None
        for nxt in ordered[position + 1:]:
            if _valid_time_pair(nxt):
                next_start = float(nxt["start"])
                break
        start = prev_end if prev_end is not None else 0.0
        if next_start is not None and next_start > start:
            end = next_start
        else:
            text = (seg.get("text_km_final") or seg.get("text_zh") or "")
            end = start + max(1.0, min(8.0, len(text) * 0.08))
        if end <= start:
            end = start + 1.0
        start = round(start, 3)
        end = round(end, 3)
        db.update_segment(seg["id"], start=start, end=end)
        seg["start"] = start
        seg["end"] = end
        fixed += 1
    return fixed


_TTS_FAILURE_KIND_LABELS: dict[str, tuple[str, str]] = {
    "rate_limited": (
        "Edge TTS quota/rate limit អស់ហើយ",
        "សូមរង់ចាំមួយសន្ទុះ រួចចុចនាំចេញម្ដងទៀត។",
    ),
    "network": (
        "មិនអាចភ្ជាប់ទៅ Edge TTS បានទេ (បណ្ដាញ/អ៊ីនធឺណិត)",
        "សូមពិនិត្យអ៊ីនធឺណិត, firewall ឬ VPN រួចចុចនាំចេញម្ដងទៀត។",
    ),
    "timeout": (
        "Edge TTS មិនឆ្លើយតបទាន់ពេល (timeout)",
        "សូមពិនិត្យអ៊ីនធឺណិត រួចចុចនាំចេញម្ដងទៀត។",
    ),
    "invalid": (
        "Edge TTS បានបដិសេធសំណើ (សំឡេង ឬអត្ថបទមិនត្រឹមត្រូវ)",
        "សូមពិនិត្យការកំណត់សំឡេងក្នុង Settings រួចចុចនាំចេញម្ដងទៀត។",
    ),
}


def _tts_failure_message(summary: dict[str, Any], still_missing: int) -> str:
    """Khmer reason for a voice run that finished without generating audio.

    The TTS stage completes normally even when every segment fails
    (failures are flagged per segment), so without this the auto-fix
    report would say "still missing" with no reason at all — and the
    user would click Export again and again with no idea what is wrong.
    """
    failures = summary.get("errors_by_kind") or {}
    if failures:
        kind = max(failures, key=lambda item: failures[item])
        count = int(failures[kind])
    else:
        kind, count = "other", still_missing
    label, advice = _TTS_FAILURE_KIND_LABELS.get(
        kind,
        (
            "ការបង្កើតសំឡេងបរាជ័យ",
            "សូមពិនិត្យ log ក្នុង backend terminal រួចចុចនាំចេញម្ដងទៀត។",
        ),
    )
    detail = f"Edge TTS បរាជ័យ {still_missing} ប្រយោគ — មូលហេតុចម្បង៖ {label}"
    if count and count != still_missing:
        detail += f" ({count} ប្រយោគ)"
    return f"{detail}។ {advice}"


async def _autofix_missing_audio(
    project_id: str, on_phase: Any
) -> dict[str, Any]:
    """Generate real Khmer voice audio for segments that lack it.

    Runs the real TTS stage (same voices, same per-speaker assignment),
    which only synthesises segments without reusable audio. Never uses demo
    tones for a real project. Returns counts plus a Khmer error when the
    voice could not be generated.
    """
    project = db.get_project(project_id)
    if not project:
        return {"attempted": False, "missing_before": 0, "generated": 0, "still_missing": 0, "error": "រកមិនឃើញគម្រោង"}
    segments = db.get_segments(project_id)
    missing = _missing_audio_segments(project_id, segments)
    if not missing:
        return {"attempted": False, "missing_before": 0, "generated": 0, "still_missing": 0, "error": None}
    cooldown = jobs.cooldown_remaining(project_id)
    if cooldown:
        # A provider quota cooldown is active: do not burn a TTS attempt
        # that is guaranteed to be refused — tell the user to wait instead.
        return {
            "attempted": False,
            "missing_before": len(missing),
            "generated": 0,
            "still_missing": len(missing),
            "error": (
                "ប្រព័ន្ធកំពុងសម្រាកក្រោយដល់កំណត់ quota។ សូមរង់ចាំប្រហែល "
                f"{cooldown} វិនាទី រួចចុចនាំចេញម្ដងទៀត។"
            ),
        }
    if jobs.is_running(project_id):
        return {
            "attempted": False,
            "missing_before": len(missing),
            "generated": 0,
            "still_missing": len(missing),
            "error": "គម្រោងកំពុងដំណើរការ សូមរង់ចាំឱ្យចប់សិន រួចចុចនាំចេញម្ដងទៀត។",
        }
    if config.DEMO_ENABLED and (project.get("source_type") != "demo"):
        return {
            "attempted": False,
            "missing_before": len(missing),
            "generated": 0,
            "still_missing": len(missing),
            "error": "មិនអាចបង្កើតសំឡេងពិតបានទេ ពេល DEMO បើក។ សូមបិទ DEMO ហើយព្យាយាមម្ដងទៀត។",
        }
    total_missing = len(missing)

    async def _report(pct: float, **kwargs: Any) -> None:
        done = kwargs.get("items_done")
        total = kwargs.get("items_total")
        if done is not None and total:
            on_phase(f"AI កំពុងបង្កើតសំឡេងខ្មែរ… {done}/{total} ប្រយោគ")
        else:
            on_phase("AI កំពុងបង្កើតសំឡេងខ្មែរ…")

    error: str | None = None
    summary: dict[str, Any] = {}
    try:
        summary = await run_tts_stage(project, _report) or {}
    except TTSRateLimitError as exc:
        LOGGER.warning("Auto-fix TTS paused by rate limit for project %s", project_id)
        if exc.retry_after:
            error = (
                "Edge TTS quota/rate limit អស់ហើយ។ សូមរង់ចាំប្រហែល "
                f"{max(1, int(exc.retry_after))} វិនាទី រួចចុចនាំចេញម្ដងទៀត។"
            )
        else:
            error = "Edge TTS quota/rate limit អស់ហើយ។ សូមរង់ចាំមួយសន្ទុះ រួចចុចនាំចេញម្ដងទៀត។"
    except asyncio.CancelledError:
        error = "ការបង្កើតសំឡេងត្រូវបានបោះបង់។ សូមចុចនាំចេញម្ដងទៀត។"
    except Exception:
        LOGGER.exception("Auto-fix TTS failed for project %s", project_id)
        error = "ការបង្កើតសំឡេងបរាជ័យ។ សូមពិនិត្យអ៊ីនធឺណិត និង Edge TTS រួចចុចនាំចេញម្ដងទៀត។"
    still = _missing_audio_segments(project_id, db.get_segments(project_id))
    # The TTS stage "completes" even when every segment fails (each failure
    # is only flagged per segment), so a run with generated == 0 and no
    # exception must still explain WHY — otherwise the user sees "still
    # missing" with no reason and clicks Export again for nothing.
    if still and error is None:
        error = _tts_failure_message(summary, len(still))
    return {
        "attempted": True,
        "missing_before": total_missing,
        "generated": max(0, total_missing - len(still)),
        "still_missing": len(still),
        "error": error,
        "failures": summary.get("errors_by_kind") or {},
        "first_error": summary.get("first_error"),
    }


_FLAG_KIND_LABELS: dict[str, str] = {
    "missing_translation": "គ្មានអត្ថបទខ្មែរ",
    "foreign_script": "អក្សរភាសាផ្សេង",
    "meaning": "អត្ថន័យ",
    "numbers": "លេខ",
    "glossary": "វាក្យសព្ទ",
}


def _remaining_flags_note(
    project_id: str, segments: list[dict], remaining: int
) -> str:
    """Name the exact lines and rules still blocking the export.

    A bare "N lines left to fix by hand" tells the user nothing about
    WHICH lines or WHAT is wrong with them, so the same lines keep
    blocking every export. List the first few with their flag kinds.
    """
    by_id = {seg["id"]: seg for seg in segments}
    flags = db.get_flags(project_id)
    kinds_by_segment: dict[int, set[str]] = {}
    for flag in flags:
        seg_id = flag.get("segment_id")
        kind = str(flag.get("kind") or "")
        if kind in TRANSLATION_FLAG_KINDS and seg_id in by_id:
            kinds_by_segment.setdefault(int(seg_id), set()).add(kind)
    review_memory = db.get_repair_review(project_id)
    lines: list[str] = []
    for seg_id in sorted(kinds_by_segment, key=lambda sid: _safe_int(by_id[sid].get("idx"))):
        labels = ", ".join(
            _FLAG_KIND_LABELS.get(k, k) for k in sorted(kinds_by_segment[seg_id])
        )
        line = f"#{_safe_int(by_id[seg_id].get('idx')) + 1} ({labels})"
        state = review_memory.get(seg_id) or {}
        if state.get("needs_human") and state.get("last_reason"):
            # The exact reason this line needs a human — not just a count.
            line += f" — {state['last_reason']}"
        lines.append(line)
    total = len(lines) or int(remaining)
    if not lines:
        return f"នៅសល់ {total} ប្រយោគត្រូវកែដោយដៃ — សូមកែក្នុង Editor ឬធីក 'នាំចេញទោះបីជាមានសញ្ញា' នៅទំព័រនាំចេញ។"
    shown = ", ".join(lines[:6])
    extra = f" និង {total - 6} ទៀត" if total > 6 else ""
    return (
        f"នៅសល់ {total} ប្រយោគត្រូវកែដោយដៃ៖ {shown}{extra} — "
        "សូមកែក្នុង Editor ឬធីក 'នាំចេញទោះបីជាមានសញ្ញា' នៅទំព័រនាំចេញ។"
    )


def _flagged_snapshot(project_id: str) -> dict[int, dict[str, Any]]:
    """Text + translation-flag kinds of every currently flagged segment.

    Snapshot of what the AI repair last saw, so a second export attempt
    can tell whether any flagged line changed since then — a re-run is
    only useful for changed lines.
    """
    segments = {seg["id"]: seg for seg in db.get_segments(project_id)}
    snapshot: dict[int, dict[str, Any]] = {}
    for flag in db.get_flags(project_id):
        try:
            seg_id = int(flag.get("segment_id"))
        except (TypeError, ValueError):
            continue
        kind = str(flag.get("kind") or "")
        if kind not in TRANSLATION_FLAG_KINDS or seg_id not in segments:
            continue
        entry = snapshot.setdefault(
            seg_id,
            {"text": segments[seg_id].get("text_km_final") or "", "flags": set()},
        )
        entry["flags"].add(kind)
    return {
        seg_id: {"text": entry["text"], "flags": sorted(entry["flags"])}
        for seg_id, entry in snapshot.items()
    }


def _repair_targets_changed(project_id: str, report: dict[str, Any]) -> bool:
    """True when a flagged line's text or flags differ from the last repair run.

    Without a snapshot there is no baseline to compare against, so report
    no change (do not re-run the same review blindly).
    """
    snapshot = report.get("repair_snapshot")
    if not isinstance(snapshot, dict):
        return False
    return _flagged_snapshot(project_id) != snapshot


def _audio_failure_is_rate_limited(report: dict[str, Any]) -> bool:
    """True when the last auto-fix TTS pass failed on quota/rate limiting.

    A second TTS pass cannot help then — it would only burn quota — so the
    export must stop and tell the user to wait instead of retrying.
    """
    audio = report.get("audio") or {}
    failures = audio.get("failures") or {}
    if "rate_limited" in failures:
        return True
    error = str(audio.get("error") or "").lower()
    return "quota" in error or "rate limit" in error


def _run_autofix_repair(
    project_id: str, on_phase: Any, report: dict[str, Any], segments: list[dict]
) -> None:
    """Run the AI translation repair once and record the outcome in the report.

    Shared by the first export attempt and a second attempt whose flagged
    lines changed since the first run. The flagged-line snapshot is
    refreshed afterwards so the next attempt can tell whether anything
    changed again.
    """
    on_phase("AI កំពុងពិនិត្យ និងកែប្រយោគដែលមានបញ្ហា…")
    report["repair_attempted"] = True
    try:
        result = asyncio.run(
            _repair_flagged_segments(project_id, start_reprocess=False)
        )
        report["repair"] = result
        if result.get("reviewed"):
            _note(report, "fixed", f"AI បានពិនិត្យ {result['reviewed']} ប្រយោគ")
        if result.get("changed"):
            _note(report, "fixed", f"AI បានកែ {result['changed']} ប្រយោគ")
        if result.get("remaining"):
            _note(
                report,
                "still_missing",
                _remaining_flags_note(
                    project_id, segments, int(result["remaining"])
                ),
            )
    except HTTPException as exc:
        _note(report, "still_missing", str(exc.detail))
    except Exception:
        LOGGER.exception("Auto-fix AI repair failed for project %s", project_id)
        _note(report, "still_missing", "AI ជួសជុលបរាជ័យ — សូមចុច AI ពិនិត្យ និងកែបញ្ហា")
    report["repair_snapshot"] = _flagged_snapshot(project_id)


def _run_autofix_audio_pass(
    project_id: str, on_phase: Any, report: dict[str, Any]
) -> None:
    """One TTS pass for segments still missing audio; records the result in the report."""
    on_phase("AI កំពុងពិនិត្យសំឡេងខ្មែរ…")
    try:
        audio = asyncio.run(_autofix_missing_audio(project_id, on_phase))
    except Exception:
        LOGGER.exception("Auto-fix voice check failed for project %s", project_id)
        audio = {"attempted": False, "missing_before": 0, "generated": 0, "still_missing": 0, "error": "ពិនិត្យសំឡេងបរាជ័យ។ សូមពិនិត្យ log ក្នុង backend terminal។"}
    report["audio"] = audio
    if audio.get("missing_before"):
        _note(report, "problems", f"ខ្វះសំឡេងខ្មែរ {audio['missing_before']} ប្រយោគ")
        if audio.get("generated"):
            _note(report, "fixed", f"បានបង្កើតសំឡេងខ្មែរ {audio['generated']} ប្រយោគ")
        if audio.get("still_missing"):
            report["audio_failed"] = True
            _note(report, "still_missing", f"នៅសល់ {audio['still_missing']} ប្រយោគខ្វះសំឡេង — សូមចុច Resume នៅទំព័រ Processing")
        if audio.get("error"):
            report["audio_failed"] = True
            _note(report, "still_missing", audio["error"])


def _autofix_before_export(
    project_id: str, on_phase: Any, report: dict[str, Any]
) -> None:
    """Diagnose the project and fix what can be fixed automatically.

    Order matters: timestamps first, then AI repair (which can clear voice
    clips for fixed lines), then voice generation for everything still
    missing. Missing Khmer text is never invented — it is only reported.
    The report is updated in place.
    """
    project = db.get_project(project_id)
    if not project:
        _note(report, "still_missing", "រកមិនឃើញគម្រោង")
        return
    segments = db.get_segments(project_id)
    if not segments:
        _note(report, "still_missing", "មិនទាន់មានប្រយោគសម្រាប់នាំចេញ")
        return
    refresh_basic_flags(project_id, segments)

    # 1. Missing/invalid timestamps.
    bad_times = [seg for seg in segments if not _valid_time_pair(seg)]
    if bad_times:
        _note(report, "problems", f"ពេលវេលាមិនត្រឹមត្រូវ {len(bad_times)} ប្រយោគ")
        try:
            fixed = _autofix_timestamps(project_id, segments)
        except Exception:
            LOGGER.exception("Auto-fix timestamps failed for project %s", project_id)
            fixed = 0
        report["timestamps_fixed"] = report.get("timestamps_fixed", 0) + fixed
        if fixed:
            _note(report, "fixed", f"បានបំពេញពេលវេលា {fixed} ប្រយោគ")

    # 2. Flagged translation lines — same AI repair as the Repair button.
    flags = db.get_flags(project_id)
    issues = translation_issue_count(flags, segments)
    if issues:
        _note(report, "problems", f"ប្រយោគមានសញ្ញាបញ្ហាបកប្រែ {issues} ប្រយោគ")
        if report.get("repair_attempted"):
            if _repair_targets_changed(project_id, report):
                # A flagged line's text or flags changed since attempt 1
                # (e.g. the export gate re-flagged a repaired line), so a
                # fresh review may fix something new.
                _run_autofix_repair(project_id, on_phase, report, segments)
            # Else: re-running the same review cannot fix lines the AI already
            # left for manual review; the first attempt already reported them.
        elif jobs.is_running(project_id):
            _note(report, "still_missing", "គម្រោងកំពុងដំណើរការ — មិនអាចជួសជុលដោយ AI បានទេ។ សូមរង់ចាំឱ្យចប់សិន។")
        elif not llm_provider.is_live(db.get_settings()):
            _note(report, "still_missing", "មិនមាន AI provider — សូមភ្ជាប់ API key ក្នុង Settings រួចចុចនាំចេញម្ដងទៀត។")
        else:
            _run_autofix_repair(project_id, on_phase, report, segments)

    # 3. Missing Khmer voice audio — after repair, which may clear clips.
    if report.get("audio_failed"):
        if report.get("audio_retry_done") or _audio_failure_is_rate_limited(report):
            # Already retried once, or the failure was quota/rate limiting:
            # another TTS pass would burn quota for nothing — just re-count.
            still = _missing_audio_segments(project_id, db.get_segments(project_id))
            if still:
                _note(report, "still_missing", f"នៅសល់ {len(still)} ប្រយោគខ្វះសំឡេង — សូមចុច Resume នៅទំព័រ Processing")
        else:
            # Bounded second TTS pass: the first attempt failed for a
            # retryable reason, so try once more for the segments that are
            # still missing audio (the marker is cleared for this pass only).
            report["audio_failed"] = False
            report["audio_retry_done"] = True
            _run_autofix_audio_pass(project_id, on_phase, report)
    else:
        _run_autofix_audio_pass(project_id, on_phase, report)

    # 4. Missing Khmer text — never invent a translation; report only.
    spoken = [seg for seg in db.get_segments(project_id) if not seg.get("non_dialogue")]
    no_text = [seg for seg in spoken if not (seg.get("text_km_final") or "").strip()]
    if no_text:
        _note(report, "problems", f"ខ្វះអត្ថបទខ្មែរ {len(no_text)} ប្រយោគ")
        shown = ", ".join(f"#{_safe_int(seg.get('idx')) + 1}" for seg in no_text[:10])
        extra = f" និង {len(no_text) - 10} ទៀត" if len(no_text) > 10 else ""
        _note(report, "still_missing", f"ប្រយោគ {shown}{extra} មិនមានអត្ថបទខ្មែរទេ — សូមបកប្រែឬវាយបញ្ចូលដោយដៃ")


def _export_failure_is_fixable(
    exc: HTTPException, report: dict[str, Any] | None = None, project_id: str | None = None
) -> bool:
    """True when an export failure is one auto-fix can still address.

    Missing audio, coverage/translation flags and bad timestamps are
    fixable; FFmpeg/render failures, validation errors and missing projects
    are not — retrying those would only fail the same way. A failure is
    also NOT fixable when the matching fix already ran in this export and
    nothing new can be tried: a second TTS pass already ran (or the
    failure was quota/rate limiting), or no flagged line changed since
    the last AI repair. In that case the export stops and tells the user
    what is still needed instead of burning a full render attempt.
    """
    if exc.status_code != 409:
        return False
    detail = str(exc.detail or "")
    if report is not None:
        if (
            ("សញ្ញាបញ្ហាបកប្រែ" in detail or "coverage" in detail)
            and report.get("repair_attempted")
            and (project_id is None or not _repair_targets_changed(project_id, report))
        ):
            return False
        if "ខ្វះសំឡេង" in detail and report.get("audio_failed"):
            if report.get("audio_retry_done") or _audio_failure_is_rate_limited(report):
                return False
    return any(
        marker in detail
        for marker in ("ខ្វះសំឡេង", "coverage", "សញ្ញាបញ្ហាបកប្រែ", "ពេលវេលា", "ខ្វះ/មាន script")
    )


def _export_with_autofix(
    project_id: str,
    body: ExportBody,
    on_phase: Any = None,
    report: dict[str, Any] | None = None,
) -> tuple[dict[str, Any] | None, dict[str, Any], HTTPException | None]:
    """Run an export with pre-export auto-fix and up to 2 attempts.

    Returns (result, autofix_report, error): result is None on failure and
    error is the final HTTPException; the report always lists what was
    found, what was fixed and what is still missing. When a report is
    passed in, it is updated in place so a polling UI sees progress live.
    """
    on_phase = on_phase or (lambda _phase: None)
    report = report if report is not None else _new_autofix_report()
    max_attempts = AUTO_FIX_MAX_ATTEMPTS if body.auto_fix else 1
    last_error: HTTPException | None = None
    for attempt in range(1, max_attempts + 1):
        report["attempts"] = attempt
        if body.auto_fix:
            on_phase("AI កំពុងជួសជុល…")
            try:
                _autofix_before_export(project_id, on_phase, report)
            except Exception:
                LOGGER.exception("Auto-fix pre-check failed for project %s", project_id)
                _note(report, "still_missing", "ការជួសជុលស្វ័យប្រវត្តិបរាជ័យ — សូមពិនិត្យ log ក្នុង backend terminal")
        try:
            result = _export_project(project_id, body)
            return {**result, "autofix": report}, report, None
        except HTTPException as exc:
            last_error = exc
            LOGGER.warning(
                "Export attempt %d/%d failed for project %s: %s",
                attempt, max_attempts, project_id, exc.detail,
            )
            if attempt < max_attempts and _export_failure_is_fixable(exc, report, project_id):
                on_phase("AI កំពុងជួសជុល…")
                continue
            return None, report, exc
        except Exception as exc:
            LOGGER.exception(
                "Export attempt %d/%d failed for project %s",
                attempt, max_attempts, project_id,
            )
            status, message = _export_error_message(exc)
            last_error = HTTPException(status_code=status, detail=message)
            if attempt < max_attempts and status == 409 and _export_failure_is_fixable(last_error, report, project_id):
                on_phase("AI កំពុងជួសជុល…")
                continue
            return None, report, last_error
    return None, report, last_error or HTTPException(
        status_code=500, detail="ការនាំចេញបរាជ័យ។"
    )


@app.post("/api/projects/{project_id}/export")
def export_project(project_id: str, body: ExportBody) -> dict[str, Any]:
    with _EXPORT_LOCK:
        if project_id in _ACTIVE_EXPORTS:
            raise HTTPException(
                status_code=409,
                detail="An export for this project is already running.",
            )
        _ACTIVE_EXPORTS.add(project_id)
    try:
        result, _report, error = _export_with_autofix(project_id, body)
        if error is not None:
            raise error
        return result
    except HTTPException:
        raise
    except Exception as exc:
        # No bare 500: every unexpected export failure is logged with its
        # full traceback and answered with a Khmer message the UI can show.
        LOGGER.exception("Export failed for project %s", project_id)
        status, message = _export_error_message(exc)
        raise HTTPException(status_code=status, detail=message) from exc
    finally:
        with _EXPORT_LOCK:
            _ACTIVE_EXPORTS.discard(project_id)


def _run_export_job(project_id: str, job_id: str, body: ExportBody) -> None:
    def _set_job_phase(phase: str) -> None:
        with _EXPORT_LOCK:
            job = _EXPORT_JOBS.get(job_id)
            if job:
                job["phase"] = phase

    # The report object is shared with the job dict by reference, so the
    # polling UI sees auto-fix progress live while the job is running.
    report = _new_autofix_report()
    with _EXPORT_LOCK:
        job = _EXPORT_JOBS.get(job_id)
        if job:
            job.update(
                status="running",
                phase="កំពុងរៀបចំសំឡេង និងវីដេអូ",
                autofix=report,
            )
    try:
        result, report, error = _export_with_autofix(
            project_id, body, on_phase=_set_job_phase, report=report
        )
        with _EXPORT_LOCK:
            job = _EXPORT_JOBS.get(job_id)
            if job:
                if error is not None:
                    job.update(
                        status="failed",
                        phase="បរាជ័យ",
                        error=str(error.detail),
                        autofix=report,
                    )
                else:
                    job.update(
                        status="done",
                        phase="បានបញ្ចប់",
                        result=result,
                        error=None,
                        autofix=report,
                    )
    except Exception as exc:
        LOGGER.exception("Background export failed for project %s", project_id)
        _, message = _export_error_message(exc)
        with _EXPORT_LOCK:
            job = _EXPORT_JOBS.get(job_id)
            if job:
                job.update(status="failed", phase="បរាជ័យ", error=message)
    finally:
        with _EXPORT_LOCK:
            _ACTIVE_EXPORTS.discard(project_id)


@app.post("/api/projects/{project_id}/export/start")
def start_export_job(project_id: str, body: ExportBody) -> dict[str, str]:
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    job_id = uuid4().hex
    with _EXPORT_LOCK:
        if project_id in _ACTIVE_EXPORTS:
            raise HTTPException(status_code=409, detail="An export for this project is already running.")
        _ACTIVE_EXPORTS.add(project_id)
        _EXPORT_JOBS[job_id] = {
            "project_id": project_id,
            "status": "queued",
            "phase": "បានដាក់ក្នុងជួរ",
            "result": None,
            "error": None,
            "autofix": _new_autofix_report(),
            "created_at": time.time(),
        }
    try:
        threading.Thread(
            target=_run_export_job,
            args=(project_id, job_id, body),
            name=f"export-{project_id}",
            daemon=True,
        ).start()
    except Exception as exc:
        with _EXPORT_LOCK:
            _ACTIVE_EXPORTS.discard(project_id)
            _EXPORT_JOBS.pop(job_id, None)
        LOGGER.exception("Could not start export thread for project %s", project_id)
        raise HTTPException(
            status_code=503,
            detail="មិនអាចចាប់ផ្តើមការនាំចេញបានទេ។ សូមព្យាយាមម្ដងទៀត។",
        ) from exc
    return {"job_id": job_id, "status": "queued"}


@app.get("/api/projects/{project_id}/export/jobs/{job_id}")
def get_export_job(project_id: str, job_id: str) -> dict[str, Any]:
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    with _EXPORT_LOCK:
        job = _EXPORT_JOBS.get(job_id)
        if not job or job.get("project_id") != project_id:
            raise HTTPException(status_code=404, detail="រកមិនឃើញការងារនាំចេញ")
        return {
            "job_id": job_id,
            "status": job["status"],
            "phase": job.get("phase"),
            "result": job.get("result"),
            "error": job.get("error"),
            "autofix": job.get("autofix"),
        }


def _export_project(project_id: str, body: ExportBody) -> dict[str, Any]:
    settings = db.get_settings()
    require = settings.get("require_coverage", True)
    if body.format not in {"mp4", "bundle"}:
        raise HTTPException(status_code=422, detail="Unsupported export format.")
    if body.frame_ratio not in {"source", "16:9", "9:16", "1:1", "4:5"}:
        raise HTTPException(status_code=422, detail="Unsupported video frame ratio.")
    if body.video_fit not in {"contain", "cover"}:
        raise HTTPException(status_code=422, detail="Unsupported video fit mode.")
    if not math.isfinite(body.video_zoom) or not 0.5 <= body.video_zoom <= 2.0:
        raise HTTPException(status_code=422, detail="Video zoom must be between 50% and 200%.")
    if body.video_fit == "cover" and body.video_zoom < 1.0:
        raise HTTPException(status_code=422, detail="Cover mode cannot zoom below 100%.")
    if body.creator_position not in {"top", "bottom"}:
        raise HTTPException(status_code=422, detail="Unsupported creator credit position.")
    if body.creator_animation not in CREATOR_ANIMATION_STYLES:
        raise HTTPException(status_code=422, detail="Unsupported creator border animation.")
    if body.creator_text_align not in {"left", "center", "right"}:
        raise HTTPException(status_code=422, detail="Unsupported creator text alignment.")
    if not math.isfinite(body.creator_badge_width) or not 20 <= body.creator_badge_width <= 90:
        raise HTTPException(status_code=422, detail="Creator badge width must be between 20% and 90%.")
    if not math.isfinite(body.creator_badge_height) or not 5 <= body.creator_badge_height <= 24:
        raise HTTPException(status_code=422, detail="Creator badge height must be between 5% and 24%.")
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", body.creator_background or "") or not re.fullmatch(r"#[0-9a-fA-F]{6}", body.creator_text_color or ""):
        raise HTTPException(status_code=422, detail="Creator badge colors must be six-digit hex colors.")
    if body.creator_background_style not in {"glass", "none", "black", "white", "custom", "gradient"}:
        raise HTTPException(status_code=422, detail="Unsupported creator badge background style.")
    if not 0 <= body.creator_opacity <= 100 or not 10 <= body.creator_text_size <= 24:
        raise HTTPException(status_code=422, detail="Creator badge opacity or text size is outside the supported range.")
    if body.creator_font not in {"Noto Sans Khmer", "Battambang", "Kantumruy Pro", "Hanuman", "Poppins"}:
        raise HTTPException(status_code=422, detail="Unsupported creator text font.")
    if not math.isfinite(body.creator_letter_spacing) or not -2 <= body.creator_letter_spacing <= 6:
        raise HTTPException(status_code=422, detail="Creator letter spacing is outside the supported range.")
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", body.creator_outline_color or ""):
        raise HTTPException(status_code=422, detail="Creator outline color must be a six-digit hex color.")
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", body.creator_border_color or ""):
        raise HTTPException(status_code=422, detail="Creator border color must be a six-digit hex color.")
    if not 0 <= body.creator_border_width <= 8:
        raise HTTPException(status_code=422, detail="Creator border width must be between 0 and 8.")
    if not math.isfinite(body.creator_x) or not 0 <= body.creator_x <= 100 or not math.isfinite(body.creator_y) or not 0 <= body.creator_y <= 100:
        raise HTTPException(status_code=422, detail="Creator position is outside the video safe bounds.")
    if not math.isfinite(body.creator_animation_speed) or not 0.25 <= body.creator_animation_speed <= 3:
        raise HTTPException(status_code=422, detail="Creator animation speed must be between 0.25x and 3x.")
    if body.creator_mode not in {"text", "logo", "logo_text"}:
        raise HTTPException(status_code=422, detail="Unsupported creator content mode.")
    if not math.isfinite(body.creator_logo_size) or not 0.5 <= body.creator_logo_size <= 1.5:
        raise HTTPException(status_code=422, detail="Creator logo size must be between 50% and 150%.")
    if body.creator_logo_shape not in {"original", "circle", "rounded"}:
        raise HTTPException(status_code=422, detail="Unsupported creator logo shape.")
    if body.creator_logo_position not in {"left", "right", "top"}:
        raise HTTPException(status_code=422, detail="Unsupported creator logo position.")
    if body.creator_border_style not in {"none", "solid", "dashed", "double", "gradient"}:
        raise HTTPException(status_code=422, detail="Unsupported creator border style.")
    if body.creator_direction not in {"cw", "ccw"} or not 1 <= body.creator_tail_length <= 6 or not 0 <= body.creator_glow <= 100:
        raise HTTPException(status_code=422, detail="Invalid creator border light settings.")
    if body.creator_timing_mode not in {"whole", "range"} or not math.isfinite(body.creator_start) or body.creator_start < 0 or (body.creator_end is not None and (not math.isfinite(body.creator_end) or body.creator_end <= body.creator_start)):
        raise HTTPException(status_code=422, detail="Invalid creator overlay timing range.")
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="រកមិនឃើញគម្រោង")
    segments = db.get_segments(project_id)
    refresh_basic_flags(project_id, segments)
    if not segments:
        raise HTTPException(status_code=409, detail="មិនទាន់មានប្រយោគសម្រាប់នាំចេញ")
    spoken = [seg for seg in segments if not seg.get("non_dialogue")]
    coverage = coverage_of(segments)
    missing = sum(1 for seg in spoken if not valid_khmer(seg.get("text_km_final")))
    translation_issues = translation_issue_count(db.get_flags(project_id), spoken)
    export_warning = None
    if require and (missing or coverage < 1.0 or translation_issues):
        export_warning = (
            f"Exported with override: {missing} segment(s) missing/invalid Khmer, "
            f"{translation_issues} flagged translation issue(s), "
            f"coverage {coverage*100:.1f}%."
        )
    if require and (missing or coverage < 1.0 or translation_issues) and not body.override_coverage:
        raise HTTPException(
            status_code=409,
            detail=(
                f"នៅសល់ {missing} ប្រយោគខ្វះ/មាន script មិនត្រឹមត្រូវ និង {translation_issues} ប្រយោគមានសញ្ញាបញ្ហាបកប្រែ "
                f"(coverage {coverage*100:.1f}%)។ សូមកែ ឬបកប្រែឡើងវិញឱ្យគ្រប់ 100% មុននាំចេញ។"
            ),
        )
    if body.format in {"mp4", "bundle"}:
        # Same rule as export auto-fix (_missing_audio_segments), so the
        # gate and the fixer can never disagree about what is missing.
        missing_audio = _missing_audio_segments(project_id, segments)
        if missing_audio:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"នៅសល់ {len(missing_audio)} ប្រយោគខ្វះសំឡេងខ្មែរ។ "
                    "សូមបើក Editor ហើយបង្កើត TTS ឡើងវិញ មុននាំចេញវីដេអូ។"
                ),
            )
    db.update_project(project_id, coverage=coverage)
    if (
        body.cover_original
        and isinstance(body.subtitle_region, list)
        and len(body.subtitle_region) == 4
    ):
        db.update_project(
            project_id, subtitle_region=json.dumps(body.subtitle_region)
        )
        project["subtitle_region"] = json.dumps(body.subtitle_region)
    out = exports_dir(project_id)

    write_srt(out / "khmerdub_km.srt", segments, "text_km_final")
    write_vtt(out / "khmerdub_km.vtt", segments, "text_km_final")
    if body.chinese_subtitles:
        write_srt(out / "khmerdub_zh.srt", segments, "text_zh")
    manifest = {
        "project": decorate_project(project),
        "speakers": db.get_speakers(project_id),
        "segments": [decorate_segment(s) for s in segments],
        "glossary": db.get_glossary(project_id),
        "options": body.model_dump(),
    }
    (out / "project.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    files: list[dict[str, Any]] = []
    zip_name = f"khmerdub_{project_id}.zip"
    zip_path = out / zip_name
    made_mp4 = _render_mp4(project, segments, body) if body.format in {"mp4", "bundle"} else None
    if body.format in {"mp4", "bundle"} and (
        not made_mp4 or not made_mp4.is_file() or made_mp4.stat().st_size <= 0
    ):
        raise HTTPException(
            status_code=502,
            detail="MP4 rendering did not produce a valid video. The project remains available to retry.",
        )

    if body.format == "bundle":
        temporary_zip = out / f".{zip_name}.{uuid4().hex}.tmp"
        try:
            with zipfile.ZipFile(temporary_zip, "w", zipfile.ZIP_DEFLATED) as zf:
                zf.write(out / "khmerdub_km.srt", "subtitles/khmerdub_km.srt")
                zf.write(out / "khmerdub_km.vtt", "subtitles/khmerdub_km.vtt")
                if body.chinese_subtitles and (out / "khmerdub_zh.srt").exists():
                    zf.write(out / "khmerdub_zh.srt", "subtitles/khmerdub_zh.srt")
                zf.write(out / "project.json", "project.json")
                for seg in segments:
                    if not seg.get("tts_path"):
                        continue
                    clip = resolve_media_file(seg["tts_path"])
                    if clip.exists():
                        zf.write(
                            clip,
                            f"audio/seg_{seg['idx']:03d}{clip.suffix}",
                            compress_type=zipfile.ZIP_STORED,
                        )
                source = _source_file(project)
                if body.include_source and source and source.stat().st_size < 250 * 1024 * 1024:
                    zf.write(
                        source,
                        f"source/{source.name}",
                        compress_type=zipfile.ZIP_STORED,
                    )
            os.replace(temporary_zip, zip_path)
        finally:
            if temporary_zip.exists():
                temporary_zip.unlink()

    for name, label in [
        ("khmerdub_km.srt", "អក្សររត់ខ្មែរ (SRT)"),
        ("khmerdub_km.vtt", "អក្សររត់ខ្មែរ (VTT)"),
    ]:
        path = out / name
        if path.exists():
            files.append(
                {
                    "name": label,
                    "filename": name,
                    "url": f"/api/projects/{project_id}/download/{'srt' if name.endswith('.srt') else 'vtt'}",
                    "size": path.stat().st_size,
                    "kind": "srt" if name.endswith(".srt") else "vtt",
                }
            )
    if body.chinese_subtitles and (out / "khmerdub_zh.srt").exists():
        path = out / "khmerdub_zh.srt"
        files.append(
            {
                "name": "អក្សររត់ចិន (SRT)",
                "filename": "khmerdub_zh.srt",
                "url": f"/api/projects/{project_id}/download/zh_srt",
                "size": path.stat().st_size,
                "kind": "zh_srt",
            }
        )
    if body.format == "bundle":
        files.append(
            {
                "name": "កញ្ចប់ពេញលេញ (ZIP)",
                "filename": zip_name,
                "url": f"/api/projects/{project_id}/download/zip",
                "size": zip_path.stat().st_size,
                "kind": "zip",
            }
        )
    if made_mp4 and made_mp4.exists():
        files.append(
            {
                "name": "វីដេអូខ្មែរ (MP4)",
                "filename": made_mp4.name,
                "url": f"/api/projects/{project_id}/download/video",
                "size": made_mp4.stat().st_size,
                "kind": "video",
            }
        )
    db.update_project(
        project_id,
        status="exported",
        export_path=zip_name if body.format == "bundle" else None,
    )
    return {
        "ok": True,
        "files": files,
        "warning": export_warning,
        "video_rendered": bool(made_mp4),
        "coverage": coverage,
        "flags": db.get_flags(project_id),
        "zip_url": media_url(project_media_ref(project_id, zip_path)) if body.format == "bundle" else None,
    }


@app.get("/api/projects/{project_id}/download/{kind}")
def download_export(project_id: str, kind: str, request: Request) -> StreamingResponse:
    if not PROJECT_ID_RE.fullmatch(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    if project.get("status") != "exported":
        raise HTTPException(
            status_code=409,
            detail="This project has changed since its last export. Create a fresh export before downloading.",
        )
    if kind == "zip" and not project.get("export_path"):
        raise HTTPException(status_code=404, detail="This project has no ZIP export.")
    allowed = {
        "video": ("khmerdub_dub.mp4", "video/mp4"),
        "srt": ("khmerdub_km.srt", "application/x-subrip; charset=utf-8"),
        "zh_srt": ("khmerdub_zh.srt", "application/x-subrip; charset=utf-8"),
        "vtt": ("khmerdub_km.vtt", "text/vtt; charset=utf-8"),
        "zip": (str(project.get("export_path") or f"khmerdub_{project_id}.zip"), "application/zip"),
    }
    if kind not in allowed:
        raise HTTPException(status_code=404, detail="Export type not found")
    filename, content_type = allowed[kind]
    path = exports_dir(project_id) / Path(filename).name
    if not path.is_file():
        raise HTTPException(status_code=404, detail="This export is not available")
    try:
        size = path.stat().st_size
    except OSError as exc:
        LOGGER.exception("Download stat failed for project %s kind %s", project_id, kind)
        raise HTTPException(status_code=404, detail="This export is not available") from exc
    start, end, status = 0, max(0, size - 1), 200
    range_header = request.headers.get("range")
    if range_header:
        match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header.strip())
        if not match or (not match.group(1) and not match.group(2)):
            raise HTTPException(status_code=416, detail="Invalid byte range", headers={"Content-Range": f"bytes */{size}"})
        if match.group(1):
            start = int(match.group(1))
            end = int(match.group(2)) if match.group(2) else end
        else:
            suffix = int(match.group(2))
            start = max(0, size - suffix)
        if start >= size or end < start:
            raise HTTPException(status_code=416, detail="Range not satisfiable", headers={"Content-Range": f"bytes */{size}"})
        end = min(end, size - 1)
        status = 206
    length = max(0, end - start + 1)
    _ACTIVE_DOWNLOADS[project_id] = _ACTIVE_DOWNLOADS.get(project_id, 0) + 1

    def stream_file():
        try:
            with path.open("rb") as handle:
                handle.seek(start)
                remaining = length
                while remaining:
                    chunk = handle.read(min(1024 * 1024, remaining))
                    if not chunk:
                        break
                    remaining -= len(chunk)
                    yield chunk
        finally:
            active = _ACTIVE_DOWNLOADS.get(project_id, 0) - 1
            if active > 0:
                _ACTIVE_DOWNLOADS[project_id] = active
            else:
                _ACTIVE_DOWNLOADS.pop(project_id, None)

    headers = {
        "Accept-Ranges": "bytes",
        "Content-Length": str(length),
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(Path(filename).name)}",
        "Cache-Control": "no-store",
    }
    if status == 206:
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    return StreamingResponse(stream_file(), status_code=status, media_type=content_type, headers=headers)


# --------------------------------------------------------------------------- #
# Settings
# --------------------------------------------------------------------------- #
class SettingsBody(BaseModel):
    llm_provider: str | None = None
    llm_model: str | None = None
    gemini_api_key: str | None = None
    gemini_quota_project: str | None = None
    claude_api_key: str | None = None
    ollama_url: str | None = None
    tts_provider: str | None = None
    tts_voice_male: str | None = None
    tts_voice_female: str | None = None
    auto_refine: bool | None = None
    stt_model: str | None = None
    stt_device: str | None = None
    stt_compute: str | None = None
    require_coverage: bool | None = None
    llm_rpm: int | None = None
    llm_burst: int | None = None
    llm_retries: int | None = None
    llm_cache: bool | None = None
    # Job router (Phase 1): how many movies run at once (1..3, default 1).
    router_max_concurrent: int | None = None
    temp_dir: str | None = None
    delete_after_download: bool | None = None
    retention_hours: int | None = None
    max_source_mb: int | None = None
    # P9: per-provider settings (keys server-side only, never echoed).
    provider_order: list[str] | None = None
    groq_api_key: str | None = None
    openrouter_api_key: str | None = None
    claude_model: str | None = None
    ollama_model: str | None = None
    nllb_model: str | None = None
    groq_model: str | None = None
    openrouter_model: str | None = None
    # P7: performance settings.
    chunk_seconds: int | None = None
    chunk_overlap: float | None = None
    fast_draft: bool | None = None
    light_separation: bool | None = None
    llm_batch_size: int | None = None


class ProviderSettingsBody(BaseModel):
    order: list[str] | None = None
    provider_order: list[str] | None = None
    providers: dict[str, Any] | None = None
    gemini_api_key: str | None = None
    claude_api_key: str | None = None
    groq_api_key: str | None = None
    openrouter_api_key: str | None = None
    gemini_model: str | None = None
    llm_model: str | None = None
    claude_model: str | None = None
    ollama_model: str | None = None
    nllb_model: str | None = None
    groq_model: str | None = None
    openrouter_model: str | None = None
    ollama_url: str | None = None


class ProviderTestBody(BaseModel):
    provider: str


def _public_settings(settings: dict[str, Any]) -> dict[str, Any]:
    """Never echo raw API keys; only a boolean that one is stored."""
    out = dict(settings)
    for key in ("gemini_api_key", "claude_api_key", "groq_api_key", "openrouter_api_key"):
        out[f"{key}_set"] = bool(out.get(key))
        out[f"{key}_hint"] = db.mask_key_hint(str(out.get(key) or ""))
        out[key] = ""
    return out


@app.get("/api/settings/providers")
def get_provider_settings() -> dict[str, Any]:
    """Per-provider settings (P9). Keys are never returned — only
    ``key_set`` and a masked ``key_hint`` (last 4 chars)."""
    db.migrate_stored_models()
    return db.get_provider_settings()


@app.post("/api/settings/providers")
def save_provider_settings(body: ProviderSettingsBody) -> dict[str, Any]:
    """Save provider order + keys + models (P9).

    An empty key field means "keep the stored key" — the frontend sends
    the key only when the user actually typed a new one. A stored legacy
    Gemini model is migrated on save.
    """
    data = body.model_dump()
    updates: dict[str, Any] = {}
    order = data.get("order") or data.get("provider_order")
    if order:
        clean = [str(p).lower() for p in order if str(p).lower() in provider_registry.KNOWN_PROVIDERS]
        if clean:
            updates["provider_order"] = clean
    for key in ("gemini_api_key", "claude_api_key", "groq_api_key", "openrouter_api_key"):
        value = data.get(key)
        if value is not None and str(value).strip():
            updates[key] = str(value).strip()
    if data.get("gemini_model"):
        updates["llm_model"] = data["gemini_model"]
    if data.get("llm_model"):
        updates["llm_model"] = data["llm_model"]
    for key in ("claude_model", "ollama_model", "nllb_model", "groq_model", "openrouter_model", "ollama_url"):
        if data.get(key):
            updates[key] = data[key]
    if isinstance(data.get("providers"), dict):
        for name, cfg in data["providers"].items():
            if not isinstance(cfg, dict) or name not in provider_registry.KNOWN_PROVIDERS:
                continue
            if cfg.get("api_key"):
                updates[f"{name}_api_key"] = str(cfg["api_key"]).strip()
            if cfg.get("model"):
                updates["llm_model" if name == "gemini" else f"{name}_model"] = cfg["model"]
    if not updates:
        return {**db.get_provider_settings(), "ok": True}
    old_settings = db.get_settings()
    db.save_settings(updates)
    cleared = 0
    key_changed = any(
        key in updates and old_settings.get(key) != updates[key]
        for key in ("gemini_api_key", "claude_api_key", "groq_api_key", "openrouter_api_key")
    )
    if key_changed:
        # Clear both persisted timers and the dispatcher's process-local
        # cooldown so a replacement key can be tried immediately.
        changed_providers = [
            key.removesuffix("_api_key")
            for key in ("gemini_api_key", "claude_api_key", "groq_api_key", "openrouter_api_key")
            if key in updates and old_settings.get(key) != updates[key]
        ]
        provider_registry.clear_cooldowns(changed_providers)
        cleared = db.clear_rate_limit_cooldowns()
    # save_settings() migrates legacy models; re-read fresh so the reply
    # shows the migrated model, not the stale stored one.
    return {**db.get_provider_settings(), "ok": True, "cooldowns_cleared": cleared}


def _resume_rate_limited_projects(provider: str) -> list[str]:
    """Resume only jobs paused by a provider that has just tested successfully."""
    provider_registry.clear_cooldowns([provider])
    resumed: list[str] = []
    for project in db.list_projects(limit=10000):
        project_id = str(project.get("id") or "")
        if not project_id or jobs.is_running(project_id):
            continue
        state = db.get_job_state(project_id) or {}
        if (
            state.get("status") != "paused"
            or str(state.get("provider") or "").lower() != provider
            or str(state.get("error_code") or "").upper() not in {"RATE_LIMITED", "QUOTA_EXHAUSTED"}
        ):
            continue
        # A successful live test proves the provider is available now; drop
        # its old persisted timer before resuming the preserved pipeline.
        db.set_job_state(project_id, retry_at=None, cooldown_seconds=0)
        if jobs.start(project_id, resume=True):
            resumed.append(project_id)
    return resumed


@app.post("/api/settings/providers/test")
async def test_provider_settings(body: ProviderTestBody) -> dict[str, Any]:
    """Test ONE provider with the JUST-SAVED key and model (P9).

    This is the fix for "key changed but still not connected": the test
    re-reads settings from SQLite (never a cached copy), migrates a
    stored legacy model first, and calls that exact provider+model.
    Returns {ok, status, error_code, message_km, model_used, latency_ms}.
    """
    provider = (body.provider or "").strip().lower()
    if provider not in provider_registry.KNOWN_PROVIDERS:
        raise HTTPException(status_code=400, detail="provider មិនស្គាល់")
    # Fresh read + migrate: never test a stale cached key/model.
    db.migrate_stored_models()
    settings = db.get_settings()
    model = provider_registry.model_for(provider, settings)
    test_settings = dict(settings)
    test_settings["llm_provider"] = provider
    started = time.perf_counter()
    try:
        result = await llm_provider.test_connection(test_settings)
    except Exception as exc:  # pragma: no cover - defensive
        result = {
            "ok": False,
            "provider": provider,
            "model": model,
            "latency_ms": int((time.perf_counter() - started) * 1000),
            "error_kind": "unknown",
            "message_km": f"តេស្តបរាជ័យ: {exc}",
        }
    error_code = None
    if not result.get("ok"):
        kind = str(result.get("error_kind") or "unknown")
        missing = not provider_registry.is_configured(provider, settings)
        error_code = {
            "auth": "MISSING_KEY" if missing else "INVALID_KEY",
            "quota": "QUOTA_EXHAUSTED",
            "rate_limit": "RATE_LIMITED",
            "model": "MODEL_ERROR",
            "network": "NETWORK_ERROR",
        }.get(kind, "UNKNOWN")
    resumed = _resume_rate_limited_projects(provider) if result.get("ok") else []
    return {
        "ok": bool(result.get("ok")),
        "status": "connected" if result.get("ok") else "error",
        "provider": provider,
        "error_code": error_code,
        "message_km": result.get("message_km") or "",
        "model_used": result.get("model") or model,
        "latency_ms": int(result.get("latency_ms") or 0),
        "resumed_count": len(resumed),
    }


@app.get("/api/settings")
async def get_settings() -> dict[str, Any]:
    settings = db.get_settings()
    health_data = await _health_data()
    return {
        "settings": _public_settings(settings),
        "storage": storage_snapshot(config.temp_dir(settings), db.list_projects(limit=10000)),
        "status": {
            "ffmpeg": bool(health_data.get("ffmpeg")),
            "edge_tts": bool(health_data.get("edge_tts")),
            "llm_live": bool(health_data.get("llm_live")),
        },
    }


@app.post("/api/settings/test")
async def test_settings(body: SettingsBody | None = None) -> dict[str, Any]:
    # P9: always test the JUST-SAVED key/model. Re-read from SQLite and
    # migrate a stored legacy model first; never test a stale cached copy.
    db.migrate_stored_models()
    settings = db.get_settings()
    if body is not None:
        for key, value in body.model_dump().items():
            if value is not None and value != "":
                settings[key] = value
    result = await llm_provider.test_connection(settings)
    if not result.get("ok"):
        kind = str(result.get("error_kind") or "unknown")
        provider = str(result.get("provider") or settings.get("llm_provider") or "")
        missing = not provider_registry.is_configured(provider, settings)
        result["error_code"] = {
            "auth": "MISSING_KEY" if missing else "INVALID_KEY",
            "quota": "QUOTA_EXHAUSTED",
            "rate_limit": "RATE_LIMITED",
            "model": "MODEL_ERROR",
            "network": "NETWORK_ERROR",
        }.get(kind, "UNKNOWN")
    else:
        result["error_code"] = None
    result["model_used"] = result.get("model")
    return result


@app.put("/api/settings")
def put_settings(body: SettingsBody) -> dict[str, Any]:
    updates = {k: v for k, v in body.model_dump().items() if v is not None}
    for key in ("gemini_api_key", "claude_api_key", "groq_api_key", "openrouter_api_key"):
        if key in updates and not str(updates[key]).strip():
            updates.pop(key)
    if "llm_rpm" in updates:
        updates["llm_rpm"] = max(1, min(600, int(updates["llm_rpm"])))
    if "llm_burst" in updates:
        updates["llm_burst"] = max(1, min(50, int(updates["llm_burst"])))
    if "llm_retries" in updates:
        updates["llm_retries"] = max(1, min(8, int(updates["llm_retries"])))
    if "router_max_concurrent" in updates:
        updates["router_max_concurrent"] = max(1, min(3, int(updates["router_max_concurrent"])))
    if "gemini_quota_project" in updates:
        quota_project = str(updates["gemini_quota_project"] or "").strip()
        if quota_project and not re.fullmatch(r"[A-Za-z0-9-]{1,128}", quota_project):
            raise HTTPException(status_code=400, detail="Google Cloud quota project ID មិនត្រឹមត្រូវ")
        updates["gemini_quota_project"] = quota_project
    if "chunk_seconds" in updates:
        updates["chunk_seconds"] = max(300, min(600, int(updates["chunk_seconds"])))
    if "chunk_overlap" in updates:
        updates["chunk_overlap"] = max(0, min(60, float(updates["chunk_overlap"])))
    if "llm_batch_size" in updates:
        updates["llm_batch_size"] = max(30, min(60, int(updates["llm_batch_size"])))
    if "provider_order" in updates:
        clean = [str(p).lower() for p in updates["provider_order"] if str(p).lower() in provider_registry.KNOWN_PROVIDERS]
        if not clean:
            updates.pop("provider_order")
        else:
            updates["provider_order"] = clean
    if "temp_dir" in updates:
        try:
            requested_temp = str(updates["temp_dir"] or "").strip()
            temp_path = Path(requested_temp).expanduser() if requested_temp else config.temp_dir({})
            drive_root = None
            if temp_path.drive and temp_path.parent == temp_path:
                # A drive root may be readable but not writable for a standard
                # Windows account. Keep app files in a dedicated child folder.
                drive_root = temp_path.drive
                temp_path = Path(f"{temp_path.drive}\\") / APP_FOLDER
            ensured_path, used_fallback = _ensure_storage_directory(temp_path, drive_root=drive_root)
            updates["temp_dir"] = str(ensured_path)
        except OSError as exc:
            raise HTTPException(status_code=400, detail=f"Cannot use temporary folder: {exc}") from exc
    if "retention_hours" in updates:
        updates["retention_hours"] = max(1, min(720, int(updates["retention_hours"])))
    if "max_source_mb" in updates:
        updates["max_source_mb"] = max(0, min(102400, int(updates["max_source_mb"])))
    if "llm_provider" in updates and updates["llm_provider"] not in {
        "demo",
        "gemini",
        "claude",
        "ollama",
        "nllb",
    }:
        raise HTTPException(status_code=400, detail="LLM provider មិនត្រឹមត្រូវ")
    if "tts_provider" in updates and updates["tts_provider"] not in {"edge", "demo", "mms"}:
        raise HTTPException(status_code=400, detail="TTS provider មិនត្រឹមត្រូវ")
    old_settings = db.get_settings()
    settings = db.save_settings(updates)
    cleared = 0
    key_changed = any(
        key in updates and old_settings.get(key) != updates[key]
        for key in ("gemini_api_key", "claude_api_key", "groq_api_key", "openrouter_api_key")
    )
    provider_changed = (
        "llm_provider" in updates
        and old_settings.get("llm_provider") != updates["llm_provider"]
    )
    quota_project_changed = (
        "gemini_quota_project" in updates
        and old_settings.get("gemini_quota_project", "") != updates["gemini_quota_project"]
    )
    if key_changed or provider_changed or quota_project_changed:
        # Clear both persisted timers and the dispatcher's process-local
        # cooldown so new credentials or provider selection take effect.
        changed_providers = [
            key.removesuffix("_api_key")
            for key in ("gemini_api_key", "claude_api_key", "groq_api_key", "openrouter_api_key")
            if key in updates and old_settings.get(key) != updates[key]
        ]
        if provider_changed:
            provider_registry.clear_cooldowns()
        elif quota_project_changed:
            provider_registry.clear_cooldowns(["gemini"])
        else:
            provider_registry.clear_cooldowns(changed_providers)
        cleared = db.clear_rate_limit_cooldowns()
    return {
        "settings": _public_settings(settings),
        "storage_fallback": bool(locals().get("used_fallback", False)),
        "cooldowns_cleared": cleared,
        "ok": True,
    }


@app.get("/api/voices")
def voices() -> dict[str, Any]:
    return {"voices": VOICES, "presets": PRESETS}
