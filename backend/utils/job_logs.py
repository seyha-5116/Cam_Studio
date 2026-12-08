"""Structured per-job logs (P10).

One JSON-lines file per project under ``<data>/logs/<project_id>.jsonl``.
Each line: ``{"ts": <epoch>, "time": <ISO>, "level": ..., "stage": ...,
"message": ..., ...extra}``. Files are capped (default 5 MB): when the cap
is exceeded the oldest half is dropped so a 2-hour job cannot fill the
disk. The API serves the file as plain text (see main.py
``GET /api/projects/{id}/logs``); keys are never written here — callers
must not pass secrets as ``message`` or ``extra``.
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

MAX_LOG_BYTES = 5 * 1024 * 1024


def _logs_dir() -> Path:
    # Local import to avoid a hard dependency at module load in tests that
    # stub ``db``; db.DATA_DIR is the canonical data folder.
    import db

    path = Path(db.DATA_DIR) / "logs"
    path.mkdir(parents=True, exist_ok=True)
    return path


def log_path(project_id: str) -> Path:
    safe = "".join(c for c in str(project_id) if c.isalnum() or c in "_-") or "unknown"
    return _logs_dir() / f"{safe}.jsonl"


def append(project_id: str, stage: str | None, level: str, message: str, **extra: Any) -> None:
    record = {
        "ts": time.time(),
        "time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "level": level,
        "stage": stage,
        "message": message,
    }
    record.update(extra)
    path = log_path(project_id)
    try:
        with path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")
        if path.stat().st_size > MAX_LOG_BYTES:
            _truncate_oldest_half(path)
    except OSError:
        pass


def _truncate_oldest_half(path: Path) -> None:
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        keep = lines[len(lines) // 2 :]
        path.write_text("\n".join(keep) + ("\n" if keep else ""), encoding="utf-8")
    except OSError:
        pass


def read_text(project_id: str, limit_lines: int = 5000) -> str:
    """Plain-text rendering of the log (one readable line per record)."""
    path = log_path(project_id)
    if not path.exists():
        return ""
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return ""
    lines = lines[-max(1, limit_lines):]
    out: list[str] = []
    for line in lines:
        try:
            rec = json.loads(line)
            stage = f"[{rec.get('stage')}] " if rec.get("stage") else ""
            out.append(f"{rec.get('time', '')} {str(rec.get('level', 'info')).upper():7} {stage}{rec.get('message', '')}")
        except (ValueError, TypeError):
            out.append(line)
    return "\n".join(out) + ("\n" if out else "")


def clear(project_id: str) -> None:
    try:
        log_path(project_id).unlink(missing_ok=True)
    except OSError:
        pass
