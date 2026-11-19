"""Shared helpers for pipeline stages."""
from __future__ import annotations

import asyncio
import re
from pathlib import Path
from typing import Awaitable, Callable

import db
import config
from pipeline.demo_data import SCRIPT

Reporter = Callable[..., Awaitable[None]]


def project_dir(project_id: str) -> Path:
    project = db.get_project(project_id)
    if not re.fullmatch(r"prj_[a-z0-9]{10}", project_id):
        raise ValueError("Invalid project id")
    settings = db.get_settings()
    root = config.temp_dir(settings)
    path = root / "projects" / project_id
    if project and project.get("storage_root"):
        legacy = Path(project["storage_root"]).expanduser() / "projects" / project_id
        if legacy.is_dir():
            path = legacy
        elif not path.exists() and Path(project["storage_root"]).expanduser().resolve() != root.resolve():
            # A project with no files yet follows the currently configured temp
            # folder; persist that choice before creating its workspace.
            db.update_project(project_id, storage_root=str(root))
    path.mkdir(parents=True, exist_ok=True)
    return path


def audio_dir(project_id: str) -> Path:
    path = project_dir(project_id) / "audio"
    path.mkdir(parents=True, exist_ok=True)
    return path


def tts_dir(project_id: str) -> Path:
    path = project_dir(project_id) / "tts"
    path.mkdir(parents=True, exist_ok=True)
    return path


def preview_dir(project_id: str) -> Path:
    path = project_dir(project_id) / "preview"
    path.mkdir(parents=True, exist_ok=True)
    return path


def exports_dir(project_id: str) -> Path:
    path = project_dir(project_id) / "exports"
    path.mkdir(parents=True, exist_ok=True)
    return path


def build_timeline() -> tuple[list[dict], float]:
    """Create deterministic segment timings from the demo script."""
    segments: list[dict] = []
    cursor = 0.6
    for i, line in enumerate(SCRIPT):
        km = line["km"]
        duration = max(1.8, min(5.2, 1.15 + len(km) / 15.0))
        start = round(cursor, 3)
        end = round(cursor + duration, 3)
        segments.append(
            {
                "idx": i,
                "start": start,
                "end": end,
                "text_zh": line["zh"],
                "text_km_draft": km,
                "text_km_final": "",
                "speaker_key": line["spk"],
                "refined": 0,
                "tts_status": "pending",
            }
        )
        cursor = end + 0.35
    return segments, round(cursor - 0.35, 3)


async def simulate(report: Reporter, seconds: float, start: float = 0, end: float = 100) -> None:
    """Deterministic, smooth progress for local demo stages."""
    steps = max(4, int(seconds / 0.08))
    for i in range(1, steps + 1):
        await asyncio.sleep(seconds / steps)
        await report(start + (end - start) * (i / steps))


def style_text(text: str, style: str = "default", mode: str = "natural") -> str:
    """Lightweight local polish used when no LLM is configured."""
    text = (text or "").strip()
    if not text:
        return text
    if mode == "formal":
        text = text.replace("ឯង", "អ្នក").replace("អើ ", "បាទ ")
    elif mode == "short":
        for filler in ("ពិតជា", "ណាស់", "មែនទេ"):
            text = text.replace(filler, "")
        text = " ".join(text.split())
    elif mode == "emotional":
        if not text.endswith(("!", "។")):
            text += "!"
    # Natural mode keeps the already-natural demo wording untouched.
    if style == "news" and mode == "natural":
        text = text.replace("ឯង", "អ្នក")
    return text.strip()
