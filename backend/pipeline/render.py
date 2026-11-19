"""Stage 9 - assemble subtitle assets and manifest."""
from __future__ import annotations

import json

from db import get_glossary, get_project, get_segments, get_speakers
from pipeline.base import Reporter, exports_dir
from utils.audio import write_srt, write_vtt


async def run(project: dict, report: Reporter) -> None:
    pid = project["id"]
    out = exports_dir(pid)
    segments = get_segments(pid)
    write_srt(out / "khmerdub_km.srt", segments, "text_km_final")
    write_vtt(out / "khmerdub_km.vtt", segments, "text_km_final")
    write_srt(out / "khmerdub_zh.srt", segments, "text_zh")
    manifest = {
        "project": get_project(pid),
        "speakers": get_speakers(pid),
        "segments": segments,
        "glossary": get_glossary(pid),
    }
    (out / "project.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    await report(100)
