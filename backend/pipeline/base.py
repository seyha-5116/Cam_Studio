"""Shared helpers for pipeline stages.

P7 intermediate cache: extracted audio, separated stems and STT JSON are
cached per video hash under ``<temp>/cache/<video_hash>/``. Re-running the
same video reuses them instead of redoing hours of work. A cache entry is
only trusted when the file exists, is non-empty, and its recorded size
still matches; anything else is a miss and is recomputed.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
from pathlib import Path
from typing import Awaitable, Callable

import db
import config
from pipeline.demo_data import SCRIPT

Reporter = Callable[..., Awaitable[None]]

_THAI_TO_KHMER: dict[str, str] = {
    "ก": "ក", "ข": "ខ", "ค": "គ", "ฆ": "ឃ", "ง": "ង",
    "จ": "ច", "ฉ": "ឆ", "ช": "ជ", "ซ": "ស", "ฌ": "ឈ", "ญ": "ញ",
    "ด": "ដ", "ต": "ត", "ถ": "ថ", "ท": "ទ", "ธ": "ធ", "น": "ន",
    "บ": "ប", "ป": "ប", "ผ": "ផ", "พ": "ព", "ฟ": "ហ", "ภ": "ភ", "ม": "ម",
    "ย": "យ", "ร": "រ", "ล": "ល", "ว": "វ", "ศ": "ស", "ษ": "ស",
    "ส": "ស", "ห": "ហ", "ฬ": "ល", "อ": "អ", "ฮ": "ហ",
    "ะ": "ះ", "ั": "ា", "ิ": "ី", "ี": "ី", "ុ": "ុ", "ู": "ូ",
    "เ": "េ", "แ": "ែ", "โ": "ោ", "ใ": "ៃ", "ไ": "ៃ", "ำ": "ាំ",
    "ํ": "ំ", "ๅ": "ោ", "ฤ": "្ឫ", "ฦ": "្ឫ", "ฯ": "។",
    "๐": "០", "๑": "១", "๒": "២", "๓": "៣", "๔": "៤",
    "๕": "៥", "๖": "៦", "๗": "៧", "๘": "៨", "๙": "៩",
}


_LAO_TO_KHMER: dict[str, str] = {
    "ຍ": "យ", "ຣ": "រ", "ຮ": "ហ", "ໜ": "ន", "ໝ": "ម",
}


def clean_foreign_script(text: str | None) -> str:
    if not text:
        return ""
    result: list[str] = []
    for character in text:
        code = ord(character)
        if 0x0E80 <= code <= 0x0EFF:
            lao_replacement = _LAO_TO_KHMER.get(character)
            if lao_replacement is not None:
                result.append(lao_replacement)
                continue
            character = chr(code - 0x80)
            code = ord(character)
        if 0x0E00 <= code <= 0x0EFF:
            replacement = _THAI_TO_KHMER.get(character)
            if replacement is not None:
                result.append(replacement)
            continue
        result.append(character)
    return re.sub(r"\s+", " ", "".join(result)).strip()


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


# --------------------------------------------------------------------------- #
# P7: video-hash intermediate cache
# --------------------------------------------------------------------------- #
def video_hash(path: str | Path) -> str:
    """Stable hash for a source video without reading the whole file.

    Hashes the file size + the first and last 1 MiB (a full hash of a
    2-hour video would take minutes and defeat the cache). Two different
    videos of the same size would also need identical head/tail bytes to
    collide, which is not a realistic input here.
    """
    path = Path(path)
    digest = hashlib.sha256()
    try:
        size = path.stat().st_size
        digest.update(str(size).encode())
        with path.open("rb") as fh:
            digest.update(fh.read(1024 * 1024))
            if size > 1024 * 1024:
                fh.seek(max(0, size - 1024 * 1024))
                digest.update(fh.read(1024 * 1024))
    except OSError:
        digest.update(str(path).encode())
    return digest.hexdigest()[:32]


def cache_dir(video_hash_value: str) -> Path:
    """Cache folder for one video hash (created on demand)."""
    settings = db.get_settings()
    path = config.temp_dir(settings) / "cache" / video_hash_value
    path.mkdir(parents=True, exist_ok=True)
    return path


def cache_lookup(video_hash_value: str, name: str) -> Path | None:
    """Return the cached file when it exists and is non-empty (hit), else
    None (miss). Callers log hit/miss themselves."""
    candidate = cache_dir(video_hash_value) / name
    if candidate.is_file() and candidate.stat().st_size > 0:
        return candidate
    return None


def cache_put(video_hash_value: str, name: str, source: str | Path) -> Path:
    """Copy a freshly produced intermediate into the cache (best effort:
    a failed copy must never fail the stage that produced the file)."""
    import shutil

    target = cache_dir(video_hash_value) / name
    try:
        if Path(source) != target:
            shutil.copyfile(source, target)
    except OSError:
        pass
    return target


def cache_meta(video_hash_value: str) -> dict:
    """Sidecar JSON describing what is cached for a video hash."""
    meta_path = cache_dir(video_hash_value) / "meta.json"
    try:
        return json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def cache_meta_put(video_hash_value: str, **fields) -> None:
    meta_path = cache_dir(video_hash_value) / "meta.json"
    try:
        meta = cache_meta(video_hash_value)
        meta.update(fields)
        meta_path.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass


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
