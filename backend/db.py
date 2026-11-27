"""SQLite persistence layer for CamDub Studio.

Every call opens a short lived connection so the module is safe to use from
FastAPI request handlers and background pipeline tasks alike.
"""
from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterable

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
PROJECTS_DIR = DATA_DIR / "projects"
DB_PATH = DATA_DIR / "khmerdub.db"

DATA_DIR.mkdir(parents=True, exist_ok=True)
PROJECTS_DIR.mkdir(parents=True, exist_ok=True)


def now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


@contextmanager
def connect():
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    source_type TEXT NOT NULL DEFAULT 'upload',
    source_url TEXT,
    source_path TEXT,
    storage_root TEXT,
    thumbnail TEXT,
    language TEXT NOT NULL DEFAULT 'zh',
    style TEXT NOT NULL DEFAULT 'drama',
    status TEXT NOT NULL DEFAULT 'queued',
    progress INTEGER NOT NULL DEFAULT 0,
    current_stage TEXT,
    stage_states TEXT NOT NULL DEFAULT '[]',
    speed_preset TEXT NOT NULL DEFAULT 'balanced',
    duration REAL NOT NULL DEFAULT 0,
    error TEXT,
    export_path TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS speakers (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    label TEXT NOT NULL,
    gender TEXT NOT NULL DEFAULT 'unknown',
    age_group TEXT NOT NULL DEFAULT 'adult',
    preset TEXT NOT NULL DEFAULT 'adult',
    voice TEXT NOT NULL DEFAULT 'km-KH-PisethNeural',
    color TEXT NOT NULL DEFAULT '#34d399',
    sample_path TEXT,
    order_idx INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS segments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    start REAL NOT NULL,
    end REAL NOT NULL,
    text_zh TEXT NOT NULL DEFAULT '',
    text_km_draft TEXT NOT NULL DEFAULT '',
    text_km_final TEXT NOT NULL DEFAULT '',
    speaker_id TEXT,
    locked INTEGER NOT NULL DEFAULT 0,
    refined INTEGER NOT NULL DEFAULT 0,
    tts_path TEXT,
    tts_duration REAL,
    tts_status TEXT NOT NULL DEFAULT 'pending',
    non_dialogue INTEGER NOT NULL DEFAULT 0,
    dialogue_reason TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS glossary (
    project_id TEXT NOT NULL,
    term TEXT NOT NULL,
    translation TEXT NOT NULL,
    PRIMARY KEY (project_id, term)
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chunks (
    project_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    start REAL NOT NULL,
    end REAL NOT NULL,
    audio_path TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    stt_status TEXT NOT NULL DEFAULT 'pending',
    translate_status TEXT NOT NULL DEFAULT 'pending',
    refine_status TEXT NOT NULL DEFAULT 'pending',
    tts_status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (project_id, idx)
);

CREATE TABLE IF NOT EXISTS segment_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    segment_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS segment_flags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    segment_id INTEGER NOT NULL,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    reason TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS flag_exemptions (
    project_id TEXT NOT NULL,
    segment_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, segment_id, kind)
);

CREATE TABLE IF NOT EXISTS repair_review (
    project_id TEXT NOT NULL,
    segment_id INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_verdict TEXT,
    last_reason TEXT,
    needs_human INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (project_id, segment_id)
);

CREATE TABLE IF NOT EXISTS job_state (
    project_id TEXT PRIMARY KEY,
    stage TEXT,
    chunk_idx INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'idle',
    error TEXT,
    retry_at REAL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stage_timings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    stage TEXT NOT NULL,
    started_at REAL NOT NULL,
    ended_at REAL NOT NULL,
    duration_seconds REAL NOT NULL,
    items_done INTEGER,
    items_per_second REAL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_segments_project ON segments(project_id, idx);
CREATE INDEX IF NOT EXISTS idx_speakers_project ON speakers(project_id, order_idx);
CREATE INDEX IF NOT EXISTS idx_chunks_project ON chunks(project_id, idx);
CREATE INDEX IF NOT EXISTS idx_versions_segment ON segment_versions(segment_id);
CREATE INDEX IF NOT EXISTS idx_flags_project ON segment_flags(project_id);
"""

PROJECT_COLUMNS = {
    "storage_root": "TEXT",
    "rights_confirmed": "INTEGER NOT NULL DEFAULT 0",
    "source_meta": "TEXT",
    "proxy_path": "TEXT",
    "waveform": "TEXT",
    "speech_duration": "REAL NOT NULL DEFAULT 0",
    "coverage": "REAL NOT NULL DEFAULT 0",
    "hard_subtitles": "INTEGER NOT NULL DEFAULT 0",
    "subtitle_region": "TEXT",
    "detected_language": "TEXT",
    "test_seconds": "REAL NOT NULL DEFAULT 0",
    "test_done": "INTEGER NOT NULL DEFAULT 0",
    "language_confirmed": "INTEGER NOT NULL DEFAULT 0",
    "scene_boundaries": "TEXT",
    "speed_preset": "TEXT NOT NULL DEFAULT 'balanced'",
    "story_title": "TEXT",
    "story_title_status": "TEXT NOT NULL DEFAULT 'pending'",
    "story_title_error": "TEXT",
}

SEGMENT_COLUMNS = {
    "non_dialogue": "INTEGER NOT NULL DEFAULT 0",
    "dialogue_reason": "TEXT",
    "tts_duration": "REAL",
}

JOB_STATE_COLUMNS = {
    "retry_at": "REAL",
}


def _migrate(conn: sqlite3.Connection) -> None:
    existing = {row["name"] for row in conn.execute("PRAGMA table_info(projects)").fetchall()}
    for name, ddl in PROJECT_COLUMNS.items():
        if name not in existing:
            conn.execute(f"ALTER TABLE projects ADD COLUMN {name} {ddl}")
    seg_existing = {row["name"] for row in conn.execute("PRAGMA table_info(segments)").fetchall()}
    for name, ddl in SEGMENT_COLUMNS.items():
        if name not in seg_existing:
            conn.execute(f"ALTER TABLE segments ADD COLUMN {name} {ddl}")
    job_existing = {row["name"] for row in conn.execute("PRAGMA table_info(job_state)").fetchall()}
    for name, ddl in JOB_STATE_COLUMNS.items():
        if name not in job_existing:
            conn.execute(f"ALTER TABLE job_state ADD COLUMN {name} {ddl}")


def init_db() -> None:
    with connect() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(SCHEMA)
        _migrate(conn)


def record_stage_timing(
    project_id: str,
    stage: str,
    started_at: float,
    ended_at: float,
    items_done: int | None = None,
) -> None:
    duration = max(0.0, ended_at - started_at)
    rate = (items_done / duration) if items_done is not None and duration > 0 else None
    with connect() as conn:
        conn.execute(
            """INSERT INTO stage_timings
               (project_id, stage, started_at, ended_at, duration_seconds, items_done, items_per_second)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (project_id, stage, started_at, ended_at, duration, items_done, rate),
        )


def get_stage_timings(project_id: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT stage, started_at, ended_at, duration_seconds, items_done, items_per_second "
            "FROM stage_timings WHERE project_id = ? ORDER BY id",
            (project_id,),
        ).fetchall()
    return [dict(row) for row in rows]


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return {k: row[k] for k in row.keys()}


def new_id(prefix: str = "prj") -> str:
    return f"{prefix}_{uuid.uuid4().hex[:10]}"


# --------------------------------------------------------------------------- #
# Projects
# --------------------------------------------------------------------------- #
def create_project(
    *,
    title: str,
    source_type: str,
    source_url: str | None = None,
    source_path: str | None = None,
    storage_root: str | None = None,
    thumbnail: str | None = None,
    language: str = "zh",
    style: str = "drama",
    duration: float = 0,
    rights_confirmed: bool = False,
    source_meta: dict[str, Any] | None = None,
) -> dict[str, Any]:
    project_id = new_id()
    ts = now()
    with connect() as conn:
        conn.execute(
            """INSERT INTO projects
            (id, title, source_type, source_url, source_path, storage_root, thumbnail, language,
             style, status, progress, current_stage, stage_states, duration,
             rights_confirmed, source_meta, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, 'ingest', '[]', ?, ?, ?, ?, ?)""",
            (
                project_id,
                title,
                source_type,
                source_url,
                source_path,
                storage_root,
                thumbnail,
                language,
                style,
                duration,
                1 if rights_confirmed else 0,
                json.dumps(source_meta, ensure_ascii=False) if source_meta else None,
                ts,
                ts,
            ),
        )
    return get_project(project_id)  # type: ignore[return-value]


def get_project(project_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    project = row_to_dict(row)
    if not project:
        return None
    try:
        project["stage_states"] = json.loads(project.get("stage_states") or "[]")
    except json.JSONDecodeError:
        project["stage_states"] = []
    try:
        project["source_meta"] = json.loads(project.get("source_meta") or "null")
    except json.JSONDecodeError:
        project["source_meta"] = None
    return project


def list_projects(limit: int = 50) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM projects ORDER BY created_at DESC LIMIT ?", (limit,)
        ).fetchall()
    projects = []
    for row in rows:
        p = row_to_dict(row)
        try:
            p["stage_states"] = json.loads(p.get("stage_states") or "[]")
        except json.JSONDecodeError:
            p["stage_states"] = []
        try:
            p["source_meta"] = json.loads(p.get("source_meta") or "null")
        except json.JSONDecodeError:
            p["source_meta"] = None
        projects.append(p)
    return projects


def update_project(project_id: str, **fields: Any) -> None:
    if not fields:
        return
    for key in ("stage_states", "waveform", "scene_boundaries", "source_meta"):
        if key in fields and fields[key] is not None and not isinstance(fields[key], str):
            fields[key] = json.dumps(fields[key], ensure_ascii=False)
    fields["updated_at"] = now()
    keys = ", ".join(f"{k} = ?" for k in fields)
    values = list(fields.values()) + [project_id]
    with connect() as conn:
        conn.execute(f"UPDATE projects SET {keys} WHERE id = ?", values)


def delete_project(project_id: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM segments WHERE project_id = ?", (project_id,))
        conn.execute("DELETE FROM speakers WHERE project_id = ?", (project_id,))
        conn.execute("DELETE FROM glossary WHERE project_id = ?", (project_id,))
        conn.execute("DELETE FROM chunks WHERE project_id = ?", (project_id,))
        conn.execute("DELETE FROM segment_flags WHERE project_id = ?", (project_id,))
        conn.execute("DELETE FROM stage_timings WHERE project_id = ?", (project_id,))
        conn.execute("DELETE FROM segment_versions WHERE segment_id IN (SELECT id FROM segments WHERE project_id = ?)", (project_id,))
        conn.execute("DELETE FROM job_state WHERE project_id = ?", (project_id,))
        conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))


def clear_project_media_refs(project_id: str) -> None:
    """Keep editable text/metadata while forgetting files removed from temp storage."""
    with connect() as conn:
        conn.execute(
            "UPDATE projects SET source_path = NULL, proxy_path = NULL, export_path = NULL WHERE id = ?",
            (project_id,),
        )
        conn.execute(
            "UPDATE segments SET tts_path = NULL, tts_duration = NULL, tts_status = 'pending' WHERE project_id = ?",
            (project_id,),
        )
        conn.execute("UPDATE speakers SET sample_path = NULL WHERE project_id = ?", (project_id,))
        conn.execute("UPDATE chunks SET audio_path = NULL WHERE project_id = ?", (project_id,))


# --------------------------------------------------------------------------- #
# Segments
# --------------------------------------------------------------------------- #
def insert_segments(project_id: str, segments: Iterable[dict[str, Any]]) -> None:
    ts = now()
    with connect() as conn:
        for seg in segments:
            conn.execute(
                """INSERT INTO segments
                (project_id, idx, start, end, text_zh, text_km_draft, text_km_final,
                 speaker_id, locked, refined, tts_path, tts_duration, tts_status,
                 non_dialogue, dialogue_reason, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    project_id,
                    seg["idx"],
                    seg["start"],
                    seg["end"],
                    seg.get("text_zh", ""),
                    seg.get("text_km_draft", ""),
                    seg.get("text_km_final", ""),
                    seg.get("speaker_id"),
                    int(seg.get("locked", 0)),
                    int(seg.get("refined", 0)),
                    seg.get("tts_path"),
                    seg.get("tts_duration"),
                    seg.get("tts_status", "pending"),
                    int(seg.get("non_dialogue", 0)),
                    seg.get("dialogue_reason"),
                    ts,
                ),
            )


def get_segments(project_id: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM segments WHERE project_id = ? ORDER BY idx", (project_id,)
        ).fetchall()
    return [row_to_dict(r) for r in rows]  # type: ignore[misc]


def get_segment(segment_id: int) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM segments WHERE id = ?", (segment_id,)).fetchone()
    return row_to_dict(row)


def update_segment(segment_id: int, **fields: Any) -> None:
    if not fields:
        return
    if "locked" in fields:
        fields["locked"] = int(bool(fields["locked"]))
    keys = ", ".join(f"{k} = ?" for k in fields)
    values = list(fields.values()) + [segment_id]
    with connect() as conn:
        conn.execute(f"UPDATE segments SET {keys} WHERE id = ?", values)


def update_segments_batch(updates):
    """Apply many segment updates in one connection/transaction.

    One SQLite commit for the whole batch instead of one open/commit per
    segment - used by the TTS/timing hot loops. Returns rows updated.
    Callers must still flush promptly (small batch size / stage end) so a
    crash does not lose more than a batch of checkpoints.
    """
    items = [(sid, dict(fields)) for sid, fields in updates if fields]
    if not items:
        return 0
    count = 0
    with connect() as conn:
        for segment_id, fields in items:
            if "locked" in fields:
                fields["locked"] = int(bool(fields["locked"]))
            keys = ", ".join(f"{k} = ?" for k in fields)
            values = list(fields.values()) + [segment_id]
            cursor = conn.execute(
                f"UPDATE segments SET {keys} WHERE id = ?", values
            )
            count += cursor.rowcount
    return count


# --------------------------------------------------------------------------- #
# Speakers
# --------------------------------------------------------------------------- #
def insert_speakers(project_id: str, speakers: Iterable[dict[str, Any]]) -> None:
    with connect() as conn:
        for i, spk in enumerate(speakers):
            conn.execute(
                """INSERT OR REPLACE INTO speakers
                (id, project_id, label, gender, age_group, preset, voice, color, sample_path, order_idx)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    spk["id"],
                    project_id,
                    spk["label"],
                    spk.get("gender", "unknown"),
                    spk.get("age_group", "adult"),
                    spk.get("preset", "adult"),
                    spk.get("voice", "km-KH-PisethNeural"),
                    spk.get("color", "#34d399"),
                    spk.get("sample_path"),
                    spk.get("order_idx", i),
                ),
            )


def get_speakers(project_id: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM speakers WHERE project_id = ? ORDER BY order_idx", (project_id,)
        ).fetchall()
    return [row_to_dict(r) for r in rows]  # type: ignore[misc]


def get_speaker(speaker_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM speakers WHERE id = ?", (speaker_id,)).fetchone()
    return row_to_dict(row)


def update_speaker(speaker_id: str, **fields: Any) -> None:
    if not fields:
        return
    keys = ", ".join(f"{k} = ?" for k in fields)
    values = list(fields.values()) + [speaker_id]
    with connect() as conn:
        conn.execute(f"UPDATE speakers SET {keys} WHERE id = ?", values)


# --------------------------------------------------------------------------- #
# Glossary
# --------------------------------------------------------------------------- #
def get_glossary(project_id: str) -> list[dict[str, str]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT term, translation FROM glossary WHERE project_id = ? ORDER BY term",
            (project_id,),
        ).fetchall()
    return [row_to_dict(r) for r in rows]  # type: ignore[misc]


def set_glossary(project_id: str, entries: list[dict[str, str]]) -> list[dict[str, str]]:
    with connect() as conn:
        conn.execute("DELETE FROM glossary WHERE project_id = ?", (project_id,))
        for entry in entries:
            term = (entry.get("term") or "").strip()
            translation = (entry.get("translation") or "").strip()
            if term and translation:
                conn.execute(
                    "INSERT OR REPLACE INTO glossary (project_id, term, translation) VALUES (?, ?, ?)",
                    (project_id, term, translation),
                )
    return get_glossary(project_id)


# --------------------------------------------------------------------------- #
# Settings
# --------------------------------------------------------------------------- #
DEFAULT_SETTINGS: dict[str, Any] = {
    "llm_provider": "demo",
    "llm_model": "gemini-3.5-flash-lite",
    "gemini_api_key": "",
    "claude_api_key": "",
    "ollama_url": "http://127.0.0.1:11434",
    "tts_provider": "edge",
    "tts_voice_male": "km-KH-PisethNeural",
    "tts_voice_female": "km-KH-SreymomNeural",
    "auto_refine": True,
    # None lets the hardware-aware default in config.WHISPER_MODEL apply
    # ("small" on CPU, "large-v3-turbo" on a GPU with enough VRAM). An explicit
    # user choice stored here still wins.
    "stt_model": None,
    "stt_device": "auto",
    "stt_compute": "auto",
    "require_coverage": True,
    "llm_rpm": 12,
    "llm_burst": 3,
    "llm_retries": 4,
    "llm_cache": True,
    "temp_dir": os.getenv("KHMERDUB_TEMP_DIR") or str(Path(tempfile.gettempdir()) / "khmerdub"),
    "delete_after_download": True,
    "retention_hours": 24,
    "max_source_mb": 4096,
}


def get_settings() -> dict[str, Any]:
    with connect() as conn:
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
    stored = {r["key"]: r["value"] for r in rows}
    settings = dict(DEFAULT_SETTINGS)
    for key, value in stored.items():
        try:
            settings[key] = json.loads(value)
        except (json.JSONDecodeError, TypeError):
            settings[key] = value
    return settings


def save_settings(updates: dict[str, Any]) -> dict[str, Any]:
    with connect() as conn:
        for key, value in updates.items():
            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
                (key, json.dumps(value, ensure_ascii=False)),
            )
    return get_settings()

# --------------------------------------------------------------------------- #
# Chunks / resumable job state
# --------------------------------------------------------------------------- #
def set_chunks(project_id: str, chunks: Iterable[dict[str, Any]]) -> None:
    ts = now()
    with connect() as conn:
        for chunk in chunks:
            conn.execute(
                """INSERT OR IGNORE INTO chunks
                (project_id, idx, start, end, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, 'pending', ?, ?)""",
                (project_id, chunk["idx"], chunk["start"], chunk["end"], ts, ts),
            )


def get_chunks(project_id: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM chunks WHERE project_id = ? ORDER BY idx", (project_id,)
        ).fetchall()
    return [row_to_dict(r) for r in rows]  # type: ignore[misc]


def update_chunk(project_id: str, idx: int, **fields: Any) -> None:
    if not fields:
        return
    fields["updated_at"] = now()
    keys = ", ".join(f"{k} = ?" for k in fields)
    values = list(fields.values()) + [project_id, idx]
    with connect() as conn:
        conn.execute(f"UPDATE chunks SET {keys} WHERE project_id = ? AND idx = ?", values)


def get_job_state(project_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM job_state WHERE project_id = ?", (project_id,)).fetchone()
    return row_to_dict(row)


def set_job_state(project_id: str, **fields: Any) -> None:
    fields.pop("project_id", None)
    fields["updated_at"] = now()
    columns = ["project_id"] + list(fields)
    placeholders = ", ".join("?" for _ in columns)
    with connect() as conn:
        conn.execute(
            f"INSERT OR REPLACE INTO job_state ({', '.join(columns)}) VALUES ({placeholders})",
            [project_id] + list(fields.values()),
        )


# --------------------------------------------------------------------------- #
# Segment versions / verification flags
# --------------------------------------------------------------------------- #
def add_version(segment_id: int, kind: str, text: str) -> None:
    with connect() as conn:
        conn.execute(
            "INSERT INTO segment_versions (segment_id, kind, text, created_at) VALUES (?, ?, ?, ?)",
            (segment_id, kind, text, now()),
        )


def get_versions(segment_id: int) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM segment_versions WHERE segment_id = ? ORDER BY id DESC",
            (segment_id,),
        ).fetchall()
    return [row_to_dict(r) for r in rows]  # type: ignore[misc]


def clear_flags(project_id: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM segment_flags WHERE project_id = ?", (project_id,))


def clear_flags_by_kind(project_id: str, kinds: list[str]) -> None:
    if not kinds:
        return
    placeholders = ",".join("?" for _ in kinds)
    with connect() as conn:
        conn.execute(
            f"DELETE FROM segment_flags WHERE project_id = ? AND kind IN ({placeholders})",
            [project_id, *kinds],
        )


def add_flag(segment_id: int, project_id: str, kind: str, reason: str) -> None:
    with connect() as conn:
        conn.execute(
            "INSERT INTO segment_flags (segment_id, project_id, kind, reason, created_at) VALUES (?, ?, ?, ?, ?)",
            (segment_id, project_id, kind, reason, now()),
        )


def add_flags_batch(project_id, flags):
    """Insert many (segment_id, kind, reason) flags in one transaction."""
    items = list(flags)
    if not items:
        return 0
    ts = now()
    with connect() as conn:
        conn.executemany(
            "INSERT INTO segment_flags (segment_id, project_id, kind, reason, created_at) VALUES (?, ?, ?, ?, ?)",
            [(sid, project_id, kind, reason, ts) for sid, kind, reason in items],
        )
    return len(items)


def get_flags(project_id: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM segment_flags WHERE project_id = ? ORDER BY id", (project_id,)
        ).fetchall()
    return [row_to_dict(r) for r in rows]  # type: ignore[misc]


def clear_segment_flags(segment_id: int) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM segment_flags WHERE segment_id = ?", (segment_id,))


def clear_segment_flags_by_kind(segment_id: int, kinds: list[str] | set[str]) -> None:
    if not kinds:
        return
    values = sorted(kinds)
    placeholders = ",".join("?" for _ in values)
    with connect() as conn:
        conn.execute(
            f"DELETE FROM segment_flags WHERE segment_id = ? AND kind IN ({placeholders})",
            [segment_id, *values],
        )

def add_flag_exemptions(
    project_id: str, segment_ids: Iterable[int], kinds: Iterable[str]
) -> int:
    """Remember that flag kinds were reviewed and accepted for segments.

    Used by the AI repair "pass" verdict: a later deterministic refresh
    (e.g. the one export runs before its coverage gate) must not re-add
    the same flag for the same line, or a repaired line stays blocked
    forever. Exemptions are cleared when the line's text changes
    (see clear_flag_exemptions), so a fresh check runs on new text.
    """
    ids = sorted({int(sid) for sid in segment_ids})
    kinds_sorted = sorted({str(kind) for kind in kinds})
    if not ids or not kinds_sorted:
        return 0
    ts = now()
    with connect() as conn:
        conn.executemany(
            "INSERT OR IGNORE INTO flag_exemptions "
            "(project_id, segment_id, kind, created_at) VALUES (?, ?, ?, ?)",
            [
                (project_id, sid, kind, ts)
                for sid in ids
                for kind in kinds_sorted
            ],
        )
    return len(ids) * len(kinds_sorted)


def get_flag_exemptions(project_id: str) -> dict[int, set[str]]:
    """Accepted flag kinds per segment id for one project."""
    with connect() as conn:
        rows = conn.execute(
            "SELECT segment_id, kind FROM flag_exemptions WHERE project_id = ?",
            (project_id,),
        ).fetchall()
    exemptions: dict[int, set[str]] = {}
    for row in rows:
        exemptions.setdefault(int(row["segment_id"]), set()).add(str(row["kind"]))
    return exemptions


def clear_flag_exemptions(
    segment_id: int | None = None, project_id: str | None = None
) -> None:
    """Drop exemptions for one segment (its text changed) or a whole project."""
    if segment_id is None and project_id is None:
        return
    with connect() as conn:
        if segment_id is not None:
            conn.execute(
                "DELETE FROM flag_exemptions WHERE segment_id = ?", (segment_id,)
            )
        else:
            conn.execute(
                "DELETE FROM flag_exemptions WHERE project_id = ?", (project_id,)
            )


def get_repair_review(project_id: str) -> dict[int, dict[str, Any]]:
    """Per-line AI-repair memory for one project.

    Remembers how many times the AI already looked at a flagged line, what
    it decided, and whether the line was declared "needs a human". Without
    this, every repair click re-asks the AI the same question about the
    same lines and gets the same answer — the "4 lines left forever" loop.
    """
    with connect() as conn:
        rows = conn.execute(
            "SELECT segment_id, attempts, last_verdict, last_reason, needs_human "
            "FROM repair_review WHERE project_id = ?",
            (project_id,),
        ).fetchall()
    return {
        int(row["segment_id"]): {
            "attempts": int(row["attempts"]),
            "last_verdict": row["last_verdict"],
            "last_reason": row["last_reason"],
            "needs_human": bool(row["needs_human"]),
        }
        for row in rows
    }


def record_repair_review(
    project_id: str,
    segment_id: int,
    *,
    attempts: int,
    verdict: str | None = None,
    reason: str | None = None,
    needs_human: bool = False,
) -> None:
    """Upsert one line's repair memory (attempts only ever grow here)."""
    with connect() as conn:
        conn.execute(
            "INSERT INTO repair_review "
            "(project_id, segment_id, attempts, last_verdict, last_reason, needs_human, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(project_id, segment_id) DO UPDATE SET "
            "attempts=excluded.attempts, last_verdict=excluded.last_verdict, "
            "last_reason=excluded.last_reason, needs_human=excluded.needs_human, "
            "updated_at=excluded.updated_at",
            (
                project_id,
                int(segment_id),
                int(attempts),
                verdict,
                reason,
                1 if needs_human else 0,
                now(),
            ),
        )


def clear_repair_review(
    segment_id: int | None = None, project_id: str | None = None
) -> None:
    """Drop repair memory for one segment (its text changed) or a project.

    A changed line gets a fresh check: the AI may fix the new text even
    though the old text needed a human.
    """
    if segment_id is None and project_id is None:
        return
    with connect() as conn:
        if segment_id is not None:
            conn.execute(
                "DELETE FROM repair_review WHERE segment_id = ?", (segment_id,)
            )
        else:
            conn.execute(
                "DELETE FROM repair_review WHERE project_id = ?", (project_id,)
            )
