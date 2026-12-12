"""CamDub job router (Phase 1): persistent queue + dispatcher + concurrency cap.

Why this exists
---------------
The pipeline keeps running jobs only in memory (``jobs.TASKS``). When the
backend restarts it forgets what was running, and ``jobs.resume_interrupted``
only resumes projects whose DB status is ``processing``/``paused`` -- it
explicitly skips ``queued`` projects. A queued project therefore sat at 0%
forever until someone force-started it by hand. There was also no queue at
all: starting a second project while one ran had no ordering, no cap and
no visibility, and the GPU/CPU device choice was silent.

What the router does
--------------------
* The queue lives in SQLite (``router_queue`` table, see ``db.py``), so it
  survives backend restarts.
* A background dispatcher ticks every 5 seconds: it reaps finished jobs
  (marking them done/failed/cancelled/paused from the project status) and
  starts the oldest queued job while a slot is free.
* ``max_concurrent`` defaults to 1 (one movie at a time) and is clamped
  to 1..3 via the ``router_max_concurrent`` setting. Paused jobs are
  NEVER auto-restarted: the user resumes them explicitly.
* The device (``cuda``/``cpu``) is recorded on each queue row and shown
  by ``GET /api/router/status``, so a CPU fallback is visible, not silent.

Phase 1 has no frontend UI. The API is ``GET /api/router/status``,
``GET /api/router/queue`` and ``POST /api/router/cancel/{project_id}``;
``POST /api/projects/{id}/start`` routes through ``enqueue()``.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any

import db
import jobs

LOGGER = logging.getLogger(__name__)

TICK_SECONDS = 5
MAX_CONCURRENT_LIMIT = 3

_DISPATCHER_TASK: asyncio.Task | None = None

# Jobs that must NOT auto-start on backend startup: they would pause again
# immediately (missing/invalid LLM key, unknown model, or an unconfirmed
# language needs a user action first). Keep in sync with
# jobs._NO_AUTO_RESUME_ERRORS and the P3 error codes in jobs.py.
_NO_AUTO_START_ERRORS = {"LLM_MISSING", "LLM_AUTH", "LLM_MODEL", "LANGUAGE_CONFIRM"}
_BLOCKED_ERROR_CODES = {"MISSING_KEY", "INVALID_KEY", "MODEL_ERROR"}


# --------------------------------------------------------------------------- #
# Settings / device
# --------------------------------------------------------------------------- #
def max_concurrent() -> int:
    """Concurrency cap from settings, default 1, clamped to 1..3."""
    try:
        value = int(db.get_settings().get("router_max_concurrent") or 1)
    except Exception:
        # A settings read must never break the router: fall back to 1.
        return 1
    return max(1, min(MAX_CONCURRENT_LIMIT, value))


def device() -> str:
    """Compute device the pipeline will use ('cuda' or 'cpu')."""
    return jobs.detect_device()


# --------------------------------------------------------------------------- #
# Queue operations
# --------------------------------------------------------------------------- #
def enqueue(project_id: str, priority: int = 0) -> dict[str, Any]:
    """Put a project in the queue. Returns a small result dict.

    ``{"queued": True, "position": N}`` when the project is (now) queued,
    ``{"queued": False, "running": True}`` when it is already running.
    Enqueueing a project that is already queued returns its existing
    1-based position instead of creating a duplicate row.
    """
    if jobs.is_running(project_id):
        return {"queued": False, "running": True, "position": 0}
    db.router_enqueue(project_id, priority=priority)
    return {
        "queued": True,
        "running": False,
        "position": db.router_queue_position(project_id),
    }


def cancel(project_id: str) -> bool:
    """Cancel a queued or running job. Returns False if nothing to cancel."""
    row = db.router_get_row(project_id)
    status = (row or {}).get("status")
    if status in {"queued", "paused"}:
        db.router_update(
            project_id, status="cancelled", finished_at=db.now(),
            error="cancelled by user",
        )
        return True
    if status == "running" and not jobs.is_running(project_id):
        # Stale 'running' row (backend restarted mid-job): just mark it.
        db.router_update(
            project_id, status="cancelled", finished_at=db.now(),
            error="cancelled by user",
        )
        return True
    if jobs.is_running(project_id):
        jobs.cancel(project_id)
        if row is not None:
            db.router_update(
                project_id, status="cancelled", finished_at=db.now(),
                error="cancelled by user",
            )
        return True
    return False


def _with_project(row: dict[str, Any]) -> dict[str, Any]:
    """Attach the project's title/status/progress to a queue row."""
    out = dict(row)
    project = db.get_project(row["project_id"])
    if project is None:
        out["title"] = row["project_id"]
        out["project_status"] = None
        out["progress"] = 0
    else:
        out["title"] = project.get("title")
        out["project_status"] = project.get("status")
        out["progress"] = project.get("progress") or 0
    return out


def get_status() -> dict[str, Any]:
    """Router status: running list, queued list, cap, and device."""
    rows = db.router_get_queue()
    running = [_with_project(r) for r in rows if r.get("status") == "running"]
    queued = [
        _with_project(r)
        for r in rows
        if r.get("status") in ("queued", "paused")
    ]
    return {
        "running": running,
        "queued": queued,
        "max_concurrent": max_concurrent(),
        "device": device(),
    }


def list_queue() -> list[dict[str, Any]]:
    """Queue rows with project info: active rows in dispatch order first
    (oldest first), then the most recent terminal rows."""
    rows = db.router_get_queue()
    active = [r for r in rows if r.get("status") in ("queued", "running", "paused")]
    terminal = [r for r in rows if r.get("status") in ("done", "failed", "cancelled")]
    return [_with_project(r) for r in active + terminal[-20:]]


# --------------------------------------------------------------------------- #
# Startup recovery
# --------------------------------------------------------------------------- #
def _blocked_from_auto_start(project_id: str) -> bool:
    """True when a job must NOT auto-start: missing/invalid key, unknown
    model, unconfirmed language, or an active provider cooldown. Same
    rules as jobs.resume_interrupted()."""
    job = db.get_job_state(project_id) or {}
    if job.get("error") in _NO_AUTO_START_ERRORS:
        return True
    if (job.get("error_code") or "") in _BLOCKED_ERROR_CODES:
        return True
    return jobs.cooldown_remaining(project_id) > 0


def recover_on_startup() -> list[str]:
    """Recover the queue after a backend restart. Returns the project ids
    that were recovered (stale 'running' rows reset, plus projects that
    were enqueued for the dispatcher).

    1. Queue rows stuck at 'running' (backend died mid-job) go back to
       'queued' so the dispatcher picks them up.
    2. Projects the DB says are 'processing' but that have no live task
       are enqueued (unless blocked, see above). A live task gets its
       queue row marked 'running' instead.
    3. Projects the DB says are 'queued' are enqueued, oldest first.
       The dispatcher starts them one at a time, so this never runs
       several movies at once. This step is the permanent fix for the
       stuck-at-0% problem: a queued project no longer waits for a
       manual force-start after a restart.
    """
    recovered: list[str] = []
    for project_id in db.router_reset_stale_running():
        recovered.append(project_id)
    # Oldest first so queue order matches project creation order.
    projects = list(reversed(db.list_projects(limit=200)))
    for project in projects:
        pid = project["id"]
        status = project.get("status")
        if status == "processing":
            if jobs.is_running(pid):
                row = db.router_get_row(pid)
                if row is None:
                    db.router_enqueue(pid, created_at=project.get("created_at"))
                    db.router_update(pid, status="running", started_at=db.now(), device=device())
                elif row.get("status") != "running":
                    db.router_update(pid, status="running", started_at=db.now(), device=device())
                continue
            if _blocked_from_auto_start(pid):
                continue
            db.router_enqueue(pid, created_at=project.get("created_at"))
            if pid not in recovered:
                recovered.append(pid)
        elif status == "queued":
            if jobs.is_running(pid):
                continue
            if _blocked_from_auto_start(pid):
                continue
            db.router_enqueue(pid, created_at=project.get("created_at"))
            if pid not in recovered:
                recovered.append(pid)
    return recovered


# --------------------------------------------------------------------------- #
# Dispatcher
# --------------------------------------------------------------------------- #
def _reap_finished() -> list[str]:
    """Mark 'running' queue rows whose task is done, from the project
    status. Paused jobs are marked 'paused' and NEVER auto-restarted."""
    reaped: list[str] = []
    for row in db.router_get_queue():
        if row.get("status") != "running":
            continue
        pid = row["project_id"]
        if jobs.is_running(pid):
            continue
        project = db.get_project(pid)
        if project is None:
            db.router_update(
                pid, status="cancelled", finished_at=db.now(),
                error="project deleted",
            )
            reaped.append(pid)
            continue
        pstatus = project.get("status")
        if pstatus in ("ready", "exported"):
            db.router_update(pid, status="done", finished_at=db.now(), error=None)
        elif pstatus == "failed":
            db.router_update(
                pid, status="failed", finished_at=db.now(),
                error=project.get("error"),
            )
        elif pstatus == "cancelled":
            db.router_update(pid, status="cancelled", finished_at=db.now(), error=None)
        elif pstatus == "paused":
            db.router_update(pid, status="paused", error=project.get("error"))
        else:
            # Task ended but the project has no terminal status (crash or
            # the job was interrupted). Surface it as failed so it is
            # visible instead of silently stuck.
            db.router_update(
                pid, status="failed", finished_at=db.now(),
                error="job ended without a terminal status",
            )
        reaped.append(pid)
    return reaped


def _adopt_live_tasks() -> list[str]:
    """Give live pipeline tasks that have no queue row (started via
    /resume, /continue, or jobs.resume_interrupted at startup) a
    'running' row, so the dispatcher can reap them and get_status()
    shows them."""
    adopted: list[str] = []
    for project in db.list_projects(limit=200):
        pid = project["id"]
        if not jobs.is_running(pid):
            continue
        row = db.router_get_row(pid)
        if row is None:
            db.router_enqueue(pid, created_at=project.get("created_at"))
            db.router_update(pid, status="running", started_at=db.now(), device=device())
            adopted.append(pid)
        elif row.get("status") != "running":
            db.router_update(pid, status="running", started_at=db.now(), device=device())
            adopted.append(pid)
    return adopted


def dispatch_once() -> dict[str, Any]:
    """One dispatcher tick: reap finished jobs, adopt orphaned live
    tasks, then start the oldest queued job while a slot is free.
    Returns a small summary (started/reaped/adopted ids)."""
    reaped = _reap_finished()
    adopted = _adopt_live_tasks()
    started: list[str] = []
    while True:
        if db.router_count_running() >= max_concurrent():
            break
        row = db.router_next_queued()
        if row is None:
            break
        pid = row["project_id"]
        db.router_update(pid, status="running", started_at=db.now(), device=device())
        if jobs.start(pid, resume=True):
            started.append(pid)
        else:
            # Start refused (cooldown / already running): put it back in
            # line and stop this tick so we do not spin on a cooldown.
            db.router_update(pid, status="queued", started_at=None, device=None)
            break
    return {"started": started, "reaped": reaped, "adopted": adopted}


async def dispatcher_loop() -> None:
    """Background task: run one tick every TICK_SECONDS, forever."""
    while True:
        try:
            # v3.0: the tick does synchronous SQLite work (reap/adopt/
            # queue scans). Running it on the event loop every 5s froze
            # every request behind it; jobs.start() is thread-safe now,
            # so the whole tick runs in a worker thread.
            await asyncio.to_thread(dispatch_once)
        except Exception:
            LOGGER.warning("Router dispatcher tick failed", exc_info=True)
        await asyncio.sleep(TICK_SECONDS)


def start_dispatcher() -> asyncio.Task | None:
    """Start the background dispatcher (no-op if already running).
    Returns the task, or None when there is no running event loop."""
    global _DISPATCHER_TASK
    if _DISPATCHER_TASK is not None and not _DISPATCHER_TASK.done():
        return _DISPATCHER_TASK
    try:
        _DISPATCHER_TASK = asyncio.create_task(dispatcher_loop())
    except RuntimeError:
        LOGGER.warning("Router dispatcher needs a running event loop", exc_info=True)
        return None
    return _DISPATCHER_TASK


def stop_dispatcher() -> asyncio.Task | None:
    """Cancel the background dispatcher. Returns the task (or None when
    it was never started) so the caller can await it."""
    global _DISPATCHER_TASK
    task = _DISPATCHER_TASK
    _DISPATCHER_TASK = None
    if task is not None and not task.done():
        task.cancel()
    return task
