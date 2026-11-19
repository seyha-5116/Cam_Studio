"""Stage 0 - real media ingest (download, probe, audio, chunks)."""
from __future__ import annotations

import asyncio
import json
import shutil
from pathlib import Path

import config
import db
from pipeline.base import Reporter, audio_dir, build_timeline, project_dir
from providers import media
from providers import stt as stt_provider
from utils.estimate import language_vote
from utils.storage import GIB, estimate_workspace_bytes

THUMB_NAME = "thumbnail.jpg"


def _duration_with_fallback(probed: float | None, project: dict) -> float | None:
    if probed:
        return float(probed)
    known = project.get("duration")
    return float(known) if known else None


async def _download(project: dict, report: Reporter) -> Path | None:
    pid = project["id"]
    folder = project_dir(pid)
    # Incomplete yt-dlp downloads are kept as ``.part`` so they can resume,
    # but must not count as a downloaded source.
    existing = sorted(
        (
            path
            for path in folder.glob("source.*")
            if path.is_file() and not path.name.endswith((".part", ".ytdl"))
        ),
        key=lambda p: p.stat().st_size,
        reverse=True,
    )
    if existing:
        return existing[0]
    url = project.get("source_url")
    if not url:
        return None

    loop = asyncio.get_running_loop()

    def hook(pct: float, message: str) -> None:
        # yt-dlp progress runs in a worker thread; schedule a safe DB update.
        loop.call_soon_threadsafe(lambda: db.update_project(pid, progress=int(min(10, pct / 10))))

    meta = project.get("source_meta") or {}
    if isinstance(meta, str):
        import json

        try:
            meta = json.loads(meta)
        except Exception:
            meta = {}
    size_mb = meta.get("size_mb") if isinstance(meta, dict) else None
    if size_mb:
        free = shutil.disk_usage(folder).free
        need = float(size_mb) * 1024 * 1024 * 3
        if free < need:
            raise RuntimeError(
                "DISK_FULL: ទំហំថាសមិនគ្រប់គ្រាន់។ "
                f"ត្រូវការ ~{need / (1024**3):.1f}GB ប៉ុន្តែនៅសល់ {free / (1024**3):.1f}GB។"
            )

    await report(2)
    path = await asyncio.to_thread(media.download_video, url, folder, progress=hook)
    await report(8)
    return path


async def run(project: dict, report: Reporter) -> None:
    pid = project["id"]
    folder = project_dir(pid)
    audio_dir(pid)

    # Fail before downloading or extracting multi-hour media when the selected
    # workspace cannot hold the source, temporary audio, and model cache.
    source_candidates = sorted(
        (
            path
            for path in folder.glob("source.*")
            if path.is_file() and not path.name.endswith((".part", ".ytdl"))
        ),
        key=lambda path: path.stat().st_size,
        reverse=True,
    )
    source_bytes = source_candidates[0].stat().st_size if source_candidates else 0
    meta = project.get("source_meta") or {}
    if isinstance(meta, str):
        try:
            meta = json.loads(meta)
        except (TypeError, ValueError):
            meta = {}
    if isinstance(meta, dict):
        source_bytes = max(source_bytes, int(float(meta.get("size_mb") or 0) * 1024 * 1024))
    known_duration = float(project.get("duration") or 0)
    if isinstance(meta, dict):
        known_duration = max(known_duration, float(meta.get("duration") or 0))
    demo_job = config.DEMO_ENABLED and project.get("source_type") == "demo"
    if not demo_job:
        required_bytes = estimate_workspace_bytes(
            source_bytes / (1024 * 1024) if source_bytes else None,
            known_duration,
        )
        free_bytes = shutil.disk_usage(folder).free
        if free_bytes < required_bytes:
            raise RuntimeError(
                "ទំហំថាសមិនគ្រប់គ្រាន់មុនចាប់ផ្តើមដំណើរការ។ "
                f"ត្រូវការ {required_bytes / GIB:.1f} GB និងនៅសល់ "
                f"{free_bytes / GIB:.1f} GB នៅទីតាំងផ្ទុកគម្រោង។ "
                "សូមជ្រើសថតបណ្ដោះអាសន្នដែលមានទំហំគ្រប់គ្រាន់ក្នុង Settings រួចព្យាយាមម្ដងទៀត។"
            )

    source = await _download(project, report)
    duration = None
    if source and source.exists():
        duration = await asyncio.to_thread(media.probe_duration, source)
        db.update_project(pid, source_path=source.name)
    elif project.get("source_path"):
        candidate = folder / project["source_path"]
        if candidate.exists():
            source = candidate
            duration = await asyncio.to_thread(media.probe_duration, source)

    # URL preview already provides a trusted duration. Use it if a local probe
    # cannot read the container header, rather than failing a valid download.
    duration = _duration_with_fallback(duration, project)

    if not duration and config.DEMO_ENABLED and project.get("source_type") == "demo":
        _, duration = build_timeline()
    if not duration:
        raise RuntimeError(
            "មិនអាចកំណត់រយៈពេលវីដេអូបានទេ។ សូមពិនិត្យថា FFmpeg/FFprobe ដំឡើងរួច ហើយឯកសារមានសុពលភាព។"
        )

    await report(30)
    db.update_project(pid, duration=round(float(duration), 3))
    project["duration"] = duration

    if source and source.exists():
        thumb = folder / THUMB_NAME
        if not thumb.exists() and await asyncio.to_thread(media.make_thumbnail, source, thumb, 1.0):
            db.update_project(pid, thumbnail=f"projects/{pid}/{THUMB_NAME}")
        await report(55)

        # A full-length H.264 proxy can take longer than extracting audio and
        # is only needed for the editor preview. Do not block every processing
        # stage on this optional transcode. The project API falls back to the
        # original source until a proxy exists.
        wav = folder / "audio" / "full.wav"
        if not wav.exists():
            await asyncio.to_thread(media.extract_audio, source, wav, 16000)
        await report(75)
        if wav.exists():
            peaks = await asyncio.to_thread(media.waveform_peaks, wav, 600)
            if peaks:
                db.update_project(pid, waveform=peaks)
            if (project.get("language") or "zh") == "auto" and not project.get(
                "detected_language"
            ):
                await _detect_language(project, wav, float(duration))
        await report(90)

    chunks = db_module_plan(duration)
    db.set_chunks(pid, chunks)
    db.update_project(pid, duration=round(float(duration), 3))
    await report(100)


async def _detect_language(project: dict, wav: Path, duration: float) -> None:
    """Sample ~10-minute chunks on speech audio and store a weighted vote."""
    settings = db.get_settings()
    starts = [0.0]
    if duration > 600:
        starts.append(duration * 0.45)
    if duration > 1200:
        starts.append(max(0.0, duration - 60))
    samples = []
    for start in starts:
        try:
            info = await asyncio.to_thread(
                stt_provider.detect_language,
                wav,
                start=start,
                window=20,
                size=settings.get("stt_model"),
                device=settings.get("stt_device"),
                compute=settings.get("stt_compute"),
            )
        except Exception:
            info = None
        if info:
            samples.append({**info, "seconds": 600 if len(starts) > 1 else max(20.0, duration)})
    if not samples:
        return
    result = language_vote(samples)
    db.update_project(
        project["id"], detected_language=json.dumps(result, ensure_ascii=False)
    )
    project["detected_language"] = json.dumps(result, ensure_ascii=False)


def db_module_plan(duration: float) -> list[dict]:
    from pipeline.chunker import plan_chunks

    return plan_chunks(duration)
