"""Stage 8 - record synthesized clip durations for accurate export timing."""
from __future__ import annotations

import asyncio
from pathlib import Path

from db import get_segments, update_project, update_segment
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
    sem = asyncio.Semaphore(8)
    errors: list[int] = []
    done = len(segments) - len(pending)

    async def probe(seg: dict) -> None:
        nonlocal done
        raw_path = Path(seg["tts_path"])
        clip = raw_path if raw_path.is_absolute() else root / raw_path
        async with sem:
            duration = await asyncio.to_thread(media.clip_duration, clip)
        if duration is None or duration <= 0:
            errors.append(seg["idx"])
        else:
            update_segment(seg["id"], tts_duration=duration)
        done += 1
        await report(done / len(segments) * 100 if segments else 100)

    if pending:
        await asyncio.gather(*(probe(seg) for seg in pending))
    if errors:
        first = errors[0]
        raise RuntimeError(
            f"Could not measure synthesized audio for {len(errors)} segments; "
            f"first failure at segment {first + 1}."
        )
    await report(100)
