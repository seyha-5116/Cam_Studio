"""Stage 8 - record synthesized clip durations for accurate export timing."""
from __future__ import annotations

import asyncio
from pathlib import Path

import config
from db import get_segments, update_project, update_segment, update_segments_batch
from pipeline.base import Reporter, project_dir
from providers import media


async def run(project: dict, report: Reporter) -> None:
    project_id = project["id"]
    segments = get_segments(project_id)
    if segments:
        update_project(project["id"], duration=max(s["end"] for s in segments))
    pending = [
        seg
        for seg in segments
        if not seg.get("non_dialogue") and seg.get("tts_path") and not seg.get("tts_duration")
    ]
    root = project_dir(project_id).parent.parent
    sem = asyncio.Semaphore(config.TIMING_CONCURRENCY)
    errors: list[int] = []
    done = len(segments) - len(pending)
    total = len(segments)
    # Duration writes are batched (one transaction per batch) instead of one
    # synchronous SQLite write per probed clip on the event loop.
    pending_writes: list[tuple[int, dict]] = []
    write_lock = asyncio.Lock()

    async def flush_writes() -> None:
        async with write_lock:
            if not pending_writes:
                return
            batch = pending_writes[:]
            del pending_writes[:]
        try:
            await asyncio.to_thread(update_segments_batch, batch)
        except Exception:
            # Batching is an optimisation; fall back to per-segment writes
            # so a duration is never lost because the batch path failed.
            for segment_id, fields in batch:
                update_segment(segment_id, **fields)

    async def probe(seg: dict) -> None:
        nonlocal done
        raw_path = Path(seg["tts_path"])
        clip = raw_path if raw_path.is_absolute() else root / raw_path
        async with sem:
            duration = await asyncio.to_thread(media.clip_duration, clip)
        if duration is None or duration <= 0:
            errors.append(seg["idx"])
        else:
            async with write_lock:
                pending_writes.append((seg["id"], {"tts_duration": duration}))
                full = len(pending_writes) >= config.TTS_DB_BATCH_SIZE
            if full:
                await flush_writes()
        done += 1
        await report(
            done / total * 100 if total else 100,
            items_done=done,
            items_total=total,
            substage="measuring clip durations",
        )

    if pending:
        await asyncio.gather(*(probe(seg) for seg in pending))
    await flush_writes()
    if errors:
        first = errors[0]
        raise RuntimeError(
            f"Could not measure synthesized audio for {len(errors)} segments; "
            f"first failure at segment {first + 1}."
        )
    await report(100)
