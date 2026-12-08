"""Stage 0 - real media ingest (download, probe, audio, chunks)."""
from __future__ import annotations

import asyncio
import json
import logging
import shutil
import time
from pathlib import Path

import config
import db
from pipeline.base import Reporter, audio_dir, build_timeline, project_dir
from providers import media
from providers import stt as stt_provider
from utils.estimate import language_vote
from utils.storage import GIB, estimate_workspace_bytes

LOGGER = logging.getLogger(__name__)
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
        # A resumed/reused file is only trusted after a completeness probe:
        # a truncated file left by a killed download still has a plausible
        # name and size, but its duration is 0 / unreadable. Treat such a
        # file as missing and re-download instead of trusting it.
        candidate = existing[0]
        info = await asyncio.to_thread(media.probe, candidate)
        duration = info.get("duration") if info else None
        complete = bool(duration and duration > 0)
        if complete:
            meta = project.get("source_meta") or {}
            if isinstance(meta, str):
                try:
                    meta = json.loads(meta)
                except Exception:
                    meta = {}
            expected_mb = meta.get("size_mb") if isinstance(meta, dict) else None
            if expected_mb:
                expected_bytes = float(expected_mb) * 1024 * 1024
                if candidate.stat().st_size < expected_bytes * 0.95:
                    LOGGER.warning(
                        "Reused source %s is truncated (%d bytes, expected ~%d); re-downloading",
                        candidate.name,
                        candidate.stat().st_size,
                        int(expected_bytes),
                    )
                    complete = False
        if complete:
            return candidate
        LOGGER.warning(
            "Reused source %s failed the completeness probe (duration=%s); "
            "treating it as missing and re-downloading",
            candidate.name,
            duration,
        )
        try:
            candidate.unlink()
        except OSError:
            LOGGER.warning("Could not delete truncated source %s", candidate.name, exc_info=True)
        # Any .part files are left in place so yt-dlp can resume from them.
    url = project.get("source_url")
    if not url:
        return None

    loop = asyncio.get_running_loop()
    started_at = time.monotonic()
    # Last real yt-dlp progress, updated by the hook below (worker thread).
    # The heartbeat reports from this so the UI shows what is actually
    # happening instead of a flat 2%.
    progress_state: dict[str, float | str] = {
        "last_message": "កំពុងចាប់ផ្តើមទាញយក…",
        "last_at": started_at,
        "last_pct": 0.0,
    }

    def hook(pct: float, message: str) -> None:
        # yt-dlp progress runs in a worker thread; schedule a safe DB update.
        progress_state["last_message"] = message
        progress_state["last_at"] = time.monotonic()
        progress_state["last_pct"] = pct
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

    await report(2, substage="download", force=True)
    # Heartbeat: yt-dlp only fires its progress hook while bytes are
    # actually downloading. If YouTube stalls the connection (bot check,
    # throttling, info fetch), the UI used to sit silently at 2% for
    # hours. Re-report every 30s so the stage visibly stays alive, and
    # fail loudly after DOWNLOAD_TIMEOUT_SECONDS instead of hanging.
    # The heartbeat now reports elapsed time, how long it has been since
    # the last real progress, and the last progress message, instead of a
    # flat 2. (media.download_video tries the player clients in order
    # web -> android_music -> android, but it does not report which client
    # is currently being tried, so the heartbeat cannot name the client;
    # the elapsed/idle times show which attempt is stalling.)
    async def _heartbeat() -> None:
        try:
            while True:
                await asyncio.sleep(30)
                elapsed = int(time.monotonic() - started_at)
                idle = int(time.monotonic() - float(progress_state["last_at"]))
                last_message = str(progress_state["last_message"])
                await report(
                    2,
                    substage=(
                        "download · "
                        f"កន្លង {elapsed // 60} នាទី {elapsed % 60} វិនាទី · "
                        f"គ្មានចលនា {idle} វិនាទី · {last_message}"
                    ),
                    force=True,
                )
        except asyncio.CancelledError:
            pass

    heartbeat = asyncio.create_task(_heartbeat())
    try:
        # P10: long videos (2h+) must not die on a short timeout. The
        # watchdog is a *no-progress* timeout, floored at one hour, so a
        # slow-but-moving download is never killed for being slow.
        timeout = max(
            int(getattr(config, "DOWNLOAD_TIMEOUT_SECONDS", 1800)),
            int(getattr(config, "DOWNLOAD_NO_PROGRESS_FLOOR_SECONDS", 3600)),
        )
        path = await asyncio.wait_for(
            asyncio.to_thread(media.download_video, url, folder, progress=hook),
            timeout=timeout,
        )
    except asyncio.TimeoutError as exc:
        raise RuntimeError(
            "ការទាញយកវីដេអូពី YouTube យូរពេក (លើស "
            f"{timeout // 60} នាទី) ហើយត្រូវបានបញ្ឈប់។ "
            "YouTube អាចកំពុងទប់ស្កាត់ (bot check / throttling)។ "
            "សូមទាញយកវីដេអូជា MP4 នៅលើកុំព្យូទ័ររបស់អ្នក ហើយ upload ឯកសារចូល CamDub Studio ជំនួសឱ្យដាក់លីង។"
        ) from exc
    except RuntimeError:
        raise
    except Exception as exc:
        # media.download_video already returns a clear Khmer message for
        # bot-check / unavailable / network failures; keep it, do not
        # replace it with a generic traceback.
        raise RuntimeError(str(exc)) from exc
    finally:
        heartbeat.cancel()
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
    # INGEST_FAST_PATH (config.py, Worker B): when a trusted duration is
    # already known (URL preview metadata or a previous probe stored on the
    # project) and the source is already local, skip ffprobe entirely.
    # Otherwise probe once; media.probe() caches the result for the rest of
    # this process. A local file is never re-encoded here: it is probed at
    # most once and its audio extracted once.
    fast_path = bool(getattr(config, "INGEST_FAST_PATH", False)) and known_duration > 0
    if source and source.exists():
        db.update_project(pid, source_path=source.name)
        if fast_path:
            duration = known_duration
        else:
            info = await asyncio.to_thread(media.probe, source)
            duration = info.get("duration") if info else None
    elif project.get("source_path"):
        candidate = folder / project["source_path"]
        if candidate.exists():
            source = candidate
            if fast_path:
                duration = known_duration
            else:
                info = await asyncio.to_thread(media.probe, source)
                duration = info.get("duration") if info else None
    await report(10, substage="probe")

    # URL preview already provides a trusted duration. Use it if a local probe
    # cannot read the container header, rather than failing a valid download.
    duration = _duration_with_fallback(duration, project)

    if not duration and config.DEMO_ENABLED and project.get("source_type") == "demo":
        _, duration = build_timeline()
    if not duration:
        raise RuntimeError(
            "មិនអាចកំណត់រយៈពេលវីដេអូបានទេ។ សូមពិនិត្យថា FFmpeg/FFprobe ដំឡើងរួច ហើយឯកសារមានសុពលភាព។"
        )

    await report(15, substage="probe")
    db.update_project(pid, duration=round(float(duration), 3))
    project["duration"] = duration

    if source and source.exists():
        # Thumbnail is a single fast frame grab (-ss before -i, one frame);
        # it stays on the hot path but costs ~a second, not a transcode.
        await report(20, substage="thumbnail")
        thumb = folder / THUMB_NAME
        if not thumb.exists() and await asyncio.to_thread(media.make_thumbnail, source, thumb, 1.0):
            db.update_project(pid, thumbnail=f"projects/{pid}/{THUMB_NAME}")
        await report(30, substage="audio")

        # A full-length H.264 proxy can take longer than extracting audio and
        # is only needed for the editor preview. Do not block every processing
        # stage on this optional transcode. The project API falls back to the
        # original source until a proxy exists.
        wav = folder / "audio" / "full.wav"
        loop = asyncio.get_running_loop()

        def audio_progress(pct: float) -> None:
            # FFmpeg progress runs in a worker thread; schedule the async
            # report on the event loop (jobs.py throttles DB writes to 2 Hz,
            # so frequent callbacks here are safe).
            loop.call_soon_threadsafe(
                lambda: asyncio.create_task(
                    report(
                        35 + pct * 0.35,
                        substage="audio",
                        items_done=int(pct),
                        items_total=100,
                    )
                )
            )

        # One 16 kHz mono extraction, cached by source size/mtime: a re-run
        # reuses full.wav instead of decoding the whole video again.
        ok, _reused = await asyncio.to_thread(
            media.extract_audio_cached,
            source,
            wav,
            16000,
            progress=audio_progress,
            total_duration=float(duration),
        )
        if not ok:
            raise RuntimeError("មិនអាចទាញសំឡេងចេញពីវីដេអូបានទេ។")
        await report(72, substage="waveform")
        if wav.exists():
            peaks = await asyncio.to_thread(media.waveform_peaks, wav, 600)
            if peaks:
                db.update_project(pid, waveform=peaks)
            if (project.get("language") or "zh") == "auto" and not project.get(
                "detected_language"
            ):
                await report(82, substage="language")
                await _detect_language(project, wav, float(duration))
        await report(90, substage="chunks")

    chunks = db_module_plan(duration)
    await report(95, substage="chunks", items_done=len(chunks), items_total=len(chunks))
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
