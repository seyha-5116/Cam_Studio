"""Stage 8 - Khmer voice synthesis with duration fitting."""
from __future__ import annotations

import asyncio
import bisect
import logging
import random
import re
from pathlib import Path
from typing import Any

import config
from db import (
    add_flag,
    clear_segment_flags_by_kind,
    get_segments,
    get_settings,
    get_speakers,
    update_segment,
    update_segments_batch,
    update_speaker,
)
from pipeline.base import Reporter, project_dir, tts_dir
from providers import media, tts_edge
from providers.tts_edge import TTSRateLimitError, TTSError
from utils.audio import make_demo_tone

PRESET_PARAMS = {
    "child": {"rate": "+8%", "pitch": "+25Hz"},
    "youth": {"rate": "+3%", "pitch": "+5Hz"},
    "adult": {"rate": "+0%", "pitch": "+0Hz"},
    "elder": {"rate": "-6%", "pitch": "-12Hz"},
}
# Maximum speech acceleration applied to keep a line inside its speech window.
# Time-stretching preserves every syllable, so a line may be spoken faster but
# is never rewritten, shortened, or cut off.
MAX_STRETCH = 2.0
# Max Edge TTS segments synthesised concurrently (config.TTS_CONCURRENCY).
# Edge rate-limits may force this back down via config, not by editing this file.
TTS_CONCURRENCY = config.TTS_CONCURRENCY

_EDGE_SEMS: dict[int, asyncio.Semaphore] = {}


def _edge_sem() -> asyncio.Semaphore:
    """Process-wide Edge TTS semaphore (one per event loop).

    Bounds concurrent Edge network calls to config.TTS_CONCURRENCY. It is
    acquired only around network synthesis inside synthesize_split — never
    through ffprobe / FFmpeg normalisation — so local work never occupies a
    network slot and the next segment can start sooner.
    """
    loop = asyncio.get_running_loop()
    sem = _EDGE_SEMS.get(id(loop))
    if sem is None:
        sem = asyncio.Semaphore(config.TTS_CONCURRENCY)
        _EDGE_SEMS[id(loop)] = sem
    return sem


class _AdaptiveGate:
    """Per-run in-flight limiter whose ceiling halves when timeouts pile up.

    Unlike the fixed process-wide Edge semaphore, this gate is created per
    TTS run and its limit can shrink: on a slow connection N parallel Edge
    calls all time out together, so after every
    config.TTS_TIMEOUTS_BEFORE_SLOWDOWN timeouts the ceiling halves
    (8 -> 4 -> 2 -> 1) instead of hammering the endpoint at full load.
    Workers acquire the gate BEFORE the per-segment deadline starts, so
    queue time never counts against a segment's timeout budget — the old
    code wrapped synthesize_one (semaphore wait included) in wait_for(),
    so segments still waiting for a slot timed out without ever calling
    Edge at all.
    """

    def __init__(self, initial: int):
        self.limit = max(1, int(initial))
        self.in_flight = 0
        self._cond = asyncio.Condition()

    @property
    def current_limit(self) -> int:
        return self.limit

    async def acquire(self) -> None:
        async with self._cond:
            while self.in_flight >= max(1, self.limit):
                await self._cond.wait()
            self.in_flight += 1

    async def release(self) -> None:
        async with self._cond:
            self.in_flight = max(0, self.in_flight - 1)
            self._cond.notify_all()

    async def reduce(self) -> int:
        """Halve the ceiling (floor 1). Returns the new limit."""
        async with self._cond:
            if self.limit > 1:
                self.limit = max(1, self.limit // 2)
            self._cond.notify_all()
            return self.limit
TTS_MAX_ATTEMPTS = 5
# Pause (seconds) before the worker's one retry of a timed-out segment.
TTS_TIMEOUT_RETRY_DELAY = 5.0
# Per-segment deadline (seconds) from config: a single line must never hang
# the stage (the previously observed 1:03:43 stall). Retries inside
# synthesize_one are cut short by the wait_for() in worker().
# Was a hardcoded 120s — but the per-call Edge timeout was only 20s, so a
# segment burned its whole budget on 4-5 futile 20s attempts and timed out
# before a retry could succeed. The deadline is now 300s by default (see
# TTS_SEGMENT_TIMEOUT_SECONDS) and the per-call timeout is 60s, so retries
# inside one segment can actually finish on a slow connection.
TTS_SEGMENT_TIMEOUT = float(config.TTS_SEGMENT_TIMEOUT_SECONDS)
# Retry backoff for transient Edge failures: exponential from a 5s base,
# capped at 120s, plus jitter; a server Retry-After is honoured up to the cap.
TTS_BACKOFF_BASE = 5.0
TTS_BACKOFF_CAP = 120.0

LOGGER = logging.getLogger(__name__)


def _gender_for_voice(voice: str | None, settings: dict) -> str | None:
    """Infer a speaker's gender from the Khmer voice already chosen for them."""
    if not voice:
        return None
    female = settings.get("tts_voice_female") or "km-KH-SreymomNeural"
    male = settings.get("tts_voice_male") or "km-KH-PisethNeural"
    lowered = voice.lower()
    if voice == female or "sreymom" in lowered:
        return "female"
    if voice == male or "piseth" in lowered:
        return "male"
    return None


def _has_reusable_audio(project_root: Path, segment: dict) -> bool:
    if segment.get("tts_status") != "ready" or not segment.get("tts_path"):
        return False
    path = Path(segment["tts_path"])
    if not path.is_absolute():
        path = project_root / path
    try:
        return path.is_file() and path.stat().st_size > 512
    except OSError:
        return False


def _voice_for_speaker(speaker: dict, settings: dict) -> str:
    if speaker.get("gender") == "female":
        return settings.get("tts_voice_female") or "km-KH-SreymomNeural"
    if speaker.get("gender") == "male":
        return settings.get("tts_voice_male") or "km-KH-PisethNeural"
    return (
        speaker.get("voice")
        or settings.get("tts_voice_male")
        or "km-KH-PisethNeural"
    )


def rel_path(project_id: str, path) -> str:
    root = project_dir(project_id).parent.parent
    return path.relative_to(root).as_posix()


def _retry_delay(attempt: int, retry_after: float | None) -> float:
    """Exponential backoff (base 5s, cap 120s) honouring Retry-After, with jitter."""
    delay = min(TTS_BACKOFF_CAP, TTS_BACKOFF_BASE * (2**attempt))
    if retry_after is not None:
        delay = max(delay, min(float(retry_after), TTS_BACKOFF_CAP))
    return delay + random.uniform(0.0, 1.0)


def _cancelled_projects() -> set[str]:
    """The job runner's cancellation set, looked up lazily to avoid a cycle."""
    try:
        from jobs import CANCELLED

        return CANCELLED
    except Exception:
        return set()


async def _edge_attempts(
    text: str,
    voice: str,
    mp3: Path,
    rate: str,
    pitch: str,
    idx: int = -1,
    sem: asyncio.Semaphore | None = None,
) -> tuple[bool, TTSError | None]:
    """Edge synthesis attempts only (network, no probing/normalising).

    Returns (ok, last_error). Retries transient failures with the P0
    exponential backoff; permanent errors fail fast after one attempt.
    The semaphore is taken per Edge attempt and released during the
    backoff sleep between attempts: holding a slot through a 5–120s
    sleep would serialize the whole stage on failing segments (8 slots,
    thousands of segments = hours).
    """
    last_error: TTSError | None = None
    # One Edge call gets a full per-call deadline (config
    # TTS_EDGE_CALL_TIMEOUT_SECONDS, 60s by default). The old code used
    # tts_edge.synthesize()'s 20s default, so on a slow connection every
    # attempt died at 20s and the segment burned its whole budget retrying.
    call_timeout = float(config.TTS_EDGE_CALL_TIMEOUT_SECONDS)
    for attempt in range(TTS_MAX_ATTEMPTS):
        if sem is None:
            ok = await tts_edge.synthesize(
                text, voice, mp3, rate=rate, pitch=pitch, timeout=call_timeout
            )
        else:
            async with sem:
                ok = await tts_edge.synthesize(
                    text, voice, mp3, rate=rate, pitch=pitch, timeout=call_timeout
                )
        if ok:
            return True, None
        last_error = getattr(tts_edge, "last_error", None)
        if isinstance(last_error, TTSRateLimitError) or (
            last_error is not None and getattr(last_error, "kind", None) == "rate_limited"
        ):
            # Rate limit / dead quota: never retry here. Retrying a 429 up
            # to 5 times with up-to-120s backoffs hammers a dead quota and
            # delays the job pause that synthesize_split (and the worker)
            # must trigger. Return at once so the caller raises
            # TTSRateLimitError and the job pauses. Only timeout/network
            # kinds keep the 5-attempt retry below.
            LOGGER.warning(
                "Edge TTS rate-limited for segment %s; not retrying",
                idx,
            )
            break
        if last_error is not None and not last_error.retryable:
            # Permanent error (bad voice/text): fail fast after 1 attempt.
            LOGGER.warning(
                "Edge TTS permanent failure for segment %s (%s); not retrying",
                idx,
                last_error.kind,
            )
            break
        if attempt + 1 >= TTS_MAX_ATTEMPTS:
            break
        retry_after = last_error.retry_after if last_error is not None else None
        await asyncio.sleep(_retry_delay(attempt, retry_after))
    return False, last_error

async def _normalize_result(
    project_id: str,
    mp3: Path,
    wav: Path,
    duration: float,
) -> tuple[str | None, float | None]:
    """Local normalisation (FFmpeg + ffprobe). Runs outside the TTS
    semaphore so the next segment's network synthesis can start sooner."""
    normalized = await asyncio.to_thread(media.normalize_speech, mp3, wav)
    if normalized:
        measured = await asyncio.to_thread(media.clip_duration, wav)
        if measured and measured > 0:
            try:
                mp3.unlink()
            except OSError:
                pass
            return rel_path(project_id, wav), measured
    return rel_path(project_id, mp3), duration


_TTS_SAFE_MESSAGES: dict[str, str] = {
    "rate_limited": "Edge TTS quota/rate limit អស់ហើយ។ សូមរង់ចាំមួយសន្ទុះ រួចព្យាយាមម្ដងទៀត។",
    "network": "មិនអាចភ្ជាប់ទៅ Edge TTS បានទេ (បណ្ដាញ/អ៊ីនធឺណិត)។ សូមពិនិត្យអ៊ីនធឺណិត ឬ firewall រួចព្យាយាមម្ដងទៀត។",
    "timeout": "Edge TTS មិនឆ្លើយតបទាន់ពេល (timeout)។ សូមពិនិត្យអ៊ីនធឺណិត រួចព្យាយាមម្ដងទៀត។",
    "invalid": "Edge TTS បានបដិសេធសំណើ (សំឡេង ឬអត្ថបទមិនត្រឹមត្រូវ)។ សូមពិនិត្យការកំណត់សំឡេងក្នុង Settings។",
}


def _safe_tts_error(last_error: TTSError | None) -> TTSError:
    """Map a typed Edge failure to a safe, user-facing Khmer error.

    The raw exception may contain a websocket URL with ephemeral tokens
    (see providers/tts_edge.py), so it must never reach a flag, a job
    error, or the UI — only the mapped kind and its Khmer message do.
    """
    kind = getattr(last_error, "kind", None) or "network"
    message = _TTS_SAFE_MESSAGES.get(
        kind,
        "ការបង្កើតសំឡេងបរាជ័យ៖ edge-tts មិនអាចភ្ជាប់បាន។ សូមពិនិត្យអ៊ីនធឺណិត ឬព្យាយាមម្តងទៀត។",
    )
    return TTSError(
        message,
        kind=kind if kind in _TTS_SAFE_MESSAGES else "network",
        retry_after=getattr(last_error, "retry_after", None),
    )


async def synthesize_split(
    project_id: str,
    segment: dict,
    voice: str,
    preset: str,
    settings: dict,
    sem: asyncio.Semaphore | None = None,
) -> tuple[str | None, float | None]:
    """Generate audio for one segment; return (media path, duration).

    The semaphore is held ONLY around Edge network calls. ffprobe duration
    checks and FFmpeg normalisation run outside it, so a slow local
    transcode never blocks the next segment's synthesis. Pass ``sem=None``
    for an uncontended call; synthesize_one passes the shared _edge_sem().
    """
    text = (segment.get("text_km_final") or segment.get("text_km_draft") or "").strip()
    if not text:
        return None, None
    out_dir = tts_dir(project_id)
    idx = segment["idx"]
    provider = (settings.get("tts_provider") or "edge").lower()
    params = PRESET_PARAMS.get(preset, PRESET_PARAMS["adult"])
    slot = max(0.5, float(segment["end"]) - float(segment["start"]))

    async def _guarded_attempts(rate: str) -> tuple[bool, TTSError | None]:
        return await _edge_attempts(text, voice, mp3, rate, params["pitch"], idx, sem=sem)

    if provider == "edge" and tts_edge.available():
        mp3 = out_dir / f"seg_{idx}.mp3"
        duration: float | None = None
        last_error: TTSError | None = None
        ok, last_error = await _guarded_attempts(params["rate"])
        if ok:
            duration = await asyncio.to_thread(media.clip_duration, mp3)
            if duration and duration > slot * MAX_STRETCH:
                faster = _faster_rate(params["rate"])
                faster_ok, faster_error = await _guarded_attempts(faster)
                if faster_ok:
                    faster_duration = await asyncio.to_thread(media.clip_duration, mp3)
                    if faster_duration is not None:
                        duration = faster_duration
                elif faster_error is not None:
                    last_error = faster_error
        if duration is None and isinstance(last_error, TTSRateLimitError):
            # Quota exhaustion must pause the job (see jobs.py) instead of
            # burning every segment's retries or failing the stage outright.
            # The demo fallback below still applies when DEMO is enabled.
            if not config.DEMO_ENABLED:
                raise TTSRateLimitError(
                    "Edge TTS rate limit exceeded while synthesising segment "
                    f"{idx}",
                    retry_after=last_error.retry_after,
                )
        if duration is not None:
            wav = out_dir / f"seg_{idx}.wav"
            return await _normalize_result(project_id, mp3, wav, duration)

    if not config.DEMO_ENABLED:
        raise _safe_tts_error(last_error)
    wav = out_dir / f"seg_{idx}.wav"
    make_demo_tone(
        wav, duration=slot, voice=voice
    )
    return rel_path(project_id, wav), slot


async def synthesize_one(
    project_id: str,
    segment: dict,
    voice: str,
    preset: str,
    settings: dict,
) -> tuple[str | None, float | None]:
    """Generate audio for one segment; return (media path, duration).

    Backwards-compatible single-call API (preview endpoint / tests / the
    stage worker): same behaviour as before, with Edge network calls bounded
    by the process-wide semaphore inside synthesize_split.
    """
    return await synthesize_split(
        project_id, segment, voice, preset, settings, _edge_sem()
    )


def _faster_rate(rate: str) -> str:
    """Derive the speed-up rate from the preset rate instead of a fixed value.

    Adds 30 percentage points to the preset's rate (adult +0% -> +30%,
    child +8% -> +38%, elder -6% -> +24%), capped at +100%.
    """
    match = re.match(r"\s*([+-]?\d+)\s*%", rate or "")
    base = int(match.group(1)) if match else 0
    return f"+{min(100, base + 30)}%"


def _slot_duration(segment: dict) -> float:
    return max(0.5, float(segment["end"]) - float(segment["start"]))


def segment_windows(segments: list[dict]) -> dict[int, float]:
    """Return how much timeline each line may occupy before the next speaker.

    The window starts at the segment start and reaches the next segment start,
    so natural pauses after a line can be used instead of rushing or clipping
    the final words. Overlapping dialogue falls back to the segment's own slot.
    """
    starts = sorted({float(seg["start"]) for seg in segments})
    windows: dict[int, float] = {}
    for segment in segments:
        start = float(segment["start"])
        slot = _slot_duration(segment)
        position = bisect.bisect_right(starts, start)
        following = starts[position] if position < len(starts) else None
        windows[segment["idx"]] = max(
            slot, following - start if following is not None else slot
        )
    return windows


def _fits_window(
    segment: dict, duration: float | None, windows: dict[int, float]
) -> bool:
    if not duration or float(duration) <= 0:
        return False
    window = windows.get(segment["idx"], _slot_duration(segment))
    return float(duration) <= window * MAX_STRETCH

async def run(project: dict, report: Reporter) -> dict[str, Any]:
    pid = project["id"]
    settings = get_settings()
    segments = [s for s in get_segments(pid) if not s.get("non_dialogue")]
    speakers = {s["id"]: s for s in get_speakers(pid)}
    if not segments:
        await report(100)
        return {"done": 0, "failed": 0, "errors_by_kind": {}, "first_error": None}

    unassigned = [
        segment for segment in segments if segment.get("speaker_id") not in speakers
    ]
    # P0: an unassigned speaker must skip-and-flag just those segments, never
    # fail the whole stage before any synthesis has run. They are flagged in
    # the pending loop below (once state/total exist) and excluded from synthesis.
    unassigned_ids = {segment["id"] for segment in unassigned}
    if unassigned:
        LOGGER.warning(
            "Skipping voice synthesis for %d segment(s) with no identified speaker",
            len(unassigned),
        )
    # Speakers often arrive with a voice but no explicit gender. The chosen
    # voice already implies one, so infer it instead of blocking the whole job.
    inferred: list[str] = []
    unresolved: list[str] = []
    for speaker in speakers.values():
        if speaker.get("gender") in {"female", "male"}:
            continue
        gender = _gender_for_voice(speaker.get("voice"), settings)
        if gender:
            update_speaker(speaker["id"], gender=gender)
            speaker["gender"] = gender
            inferred.append(str(speaker.get("label") or speaker["id"]))
        else:
            unresolved.append(str(speaker.get("label") or speaker["id"]))
    if inferred:
        LOGGER.info(
            "Inferred speaker gender from the assigned voice: %s",
            ", ".join(sorted(inferred)),
        )
    if unresolved:
        # Never stop the pipeline for this: use the assigned/default voice and
        # let the user correct it in Voice Casting.
        LOGGER.warning(
            "Speaker gender is not confirmed for: %s. Using the assigned voice.",
            ", ".join(sorted(unresolved)),
        )

    state = {"done": 0, "processed": 0}
    errors: list[tuple[int, str, str]] = []
    overlong: list[dict] = []
    windows = segment_windows(segments)
    lock = asyncio.Lock()
    total = len(segments)
    pending = []
    project_root = project_dir(pid).parent.parent
    # A rate-limit hit in any worker pauses the whole job (jobs.py) instead
    # of burning the remaining segments' retries against a dead quota.
    quota_hit = asyncio.Event()
    quota_retry_after: list[float | None] = [None]
    cancelled = _cancelled_projects()
    # Adaptive concurrency for this run: workers acquire the gate BEFORE
    # the per-segment deadline starts (see _AdaptiveGate). Timeouts
    # counted here halve the gate's ceiling every
    # TTS_TIMEOUTS_BEFORE_SLOWDOWN hits.
    gate = _AdaptiveGate(config.TTS_CONCURRENCY)
    timeouts = 0

    # Batched checkpoint writes: successful segments accumulate here and are
    # flushed to SQLite in one transaction per TTS_DB_BATCH_SIZE completions
    # (and always at stage end / quota / cancel), instead of one synchronous
    # write per segment on the event loop. Failures still write immediately
    # via record_error so a flag is never lost behind a batch.
    pending_writes: list[tuple[int, dict]] = []

    async def _flush_writes() -> None:
        async with lock:
            if not pending_writes:
                return
            batch = pending_writes[:]
            del pending_writes[:]
        try:
            await asyncio.to_thread(update_segments_batch, batch)
        except Exception:
            # Batching is an optimisation, not a correctness requirement.
            # Fall back to per-segment writes so a checkpoint is never lost
            # because the batch path failed.
            LOGGER.warning(
                "Batched segment write failed; falling back to per-segment writes",
                exc_info=True,
            )
            for segment_id, fields in batch:
                update_segment(segment_id, **fields)

    async def _queue_write(segment_id: int, fields: dict) -> None:
        async with lock:
            pending_writes.append((segment_id, fields))
            full = len(pending_writes) >= config.TTS_DB_BATCH_SIZE
        if full:
            await _flush_writes()

    for seg in segments:
        if seg["id"] in unassigned_ids:
            add_flag(
                seg["id"],
                pid,
                "tts_failed",
                "គ្មានតួអង្គត្រូវបានកំណត់សម្រាប់ប្រយោគនេះ។ សូមកំណត់តួអង្គ រួចបង្កើតសំឡេងឡើងវិញ។",
            )
            state["processed"] += 1
            continue
        if _has_reusable_audio(project_root, seg):
            duration = seg.get("tts_duration")
            raw_path = Path(seg["tts_path"])
            clip = raw_path if raw_path.is_absolute() else project_root / raw_path
            if clip.suffix.lower() != ".wav":
                wav = clip.with_suffix(".wav")
                if await asyncio.to_thread(media.normalize_speech, clip, wav):
                    measured = await asyncio.to_thread(media.clip_duration, wav)
                    normalized = rel_path(pid, wav)
                    if measured:
                        await _queue_write(
                            seg["id"],
                            {
                                "tts_path": normalized,
                                "tts_duration": measured,
                                "tts_status": "ready",
                            },
                        )
                        seg["tts_path"] = normalized
                        seg["tts_duration"] = measured
                        seg["tts_status"] = "ready"
                        duration = measured
                        try:
                            clip.unlink()
                        except OSError:
                            pass
            if not duration:
                duration = await asyncio.to_thread(media.clip_duration, clip)
                if duration:
                    await _queue_write(seg["id"], {"tts_duration": duration})
                    seg["tts_duration"] = duration
            if _fits_window(seg, duration, windows):
                state["done"] += 1
                state["processed"] += 1
            else:
                overlong.append(seg)
        else:
            pending.append(seg)
    # Checkpoint any reusable-audio writes before synthesis starts.
    await _flush_writes()

    async def _report_progress() -> None:
        await report(
            5 + state["processed"] / total * 75,
            items_done=state["processed"],
            items_total=total,
            substage="voice synthesis",
        )

    async def record_error(seg: dict, error: str, kind: str = "other") -> None:
        # Never discard audio that already exists on disk: keep the previous
        # clip (and its duration) and only flag the failure for re-synthesis.
        # tts_path is cleared only when there is no usable file to keep.
        if _has_reusable_audio(project_root, seg):
            # Restore the status the worker moved to "synthesizing" so the
            # kept clip still counts as reusable on the next run.
            update_segment(seg["id"], tts_status="ready")
            add_flag(seg["id"], pid, "tts_failed", error)
            async with lock:
                errors.append((seg["idx"], error, kind))
                state["processed"] += 1
            await _report_progress()
            return
        update_segment(
            seg["id"], tts_path=None, tts_duration=None, tts_status="error"
        )
        seg["tts_path"] = None
        seg["tts_duration"] = None
        seg["tts_status"] = "error"
        add_flag(seg["id"], pid, "tts_failed", error)
        async with lock:
            errors.append((seg["idx"], error, kind))
            state["processed"] += 1
        await _report_progress()

    async def worker(seg: dict) -> None:
        # Cancellation is checked before starting each worker, and quota
        # exhaustion short-circuits the remaining segments. Edge concurrency
        # is bounded by the per-run adaptive gate (held only around network
        # synthesis inside synthesize_one, never through ffprobe / FFmpeg
        # normalisation), so a normalising segment never blocks the next
        # segment's synthesis — and the gate is acquired BEFORE the
        # per-segment deadline starts, so queue time never counts against
        # a segment's timeout budget.
        nonlocal timeouts
        if pid in cancelled:
            raise asyncio.CancelledError
        if quota_hit.is_set():
            await record_error(
                seg,
                "Skipped: Edge TTS rate limit was already hit for this run.",
                kind="rate_limited",
            )
            return
        speaker = speakers.get(seg.get("speaker_id") or "", {})
        voice = _voice_for_speaker(speaker, settings)
        preset = speaker.get("preset") or "adult"
        # Only the status moves to "synthesizing": the previous tts_path
        # stays in the DB (and on disk) until a new clip succeeds, so a
        # failed attempt can never wipe a good clip.
        update_segment(seg["id"], tts_status="synthesizing")
        await gate.acquire()
        try:
            path, duration = None, None
            for attempt in range(2):  # one retry on timeout, then fail
                try:
                    path, duration = await asyncio.wait_for(
                        synthesize_one(pid, seg, voice, preset, settings),
                        timeout=TTS_SEGMENT_TIMEOUT,
                    )
                    break
                except TTSRateLimitError as exc:
                    quota_hit.set()
                    quota_retry_after[0] = exc.retry_after
                    await record_error(seg, str(exc), kind="rate_limited")
                    return
                except asyncio.TimeoutError:
                    async with lock:
                        timeouts += 1
                        hit = timeouts
                    if hit % config.TTS_TIMEOUTS_BEFORE_SLOWDOWN == 0:
                        new_limit = await gate.reduce()
                        LOGGER.warning(
                            "Edge TTS timed out %d time(s) in this run; "
                            "halving Edge concurrency to %d",
                            hit,
                            new_limit,
                        )
                    if attempt == 0:
                        # Transient timeout on a slow connection: one retry
                        # after a short pause before giving up on the line.
                        await asyncio.sleep(TTS_TIMEOUT_RETRY_DELAY)
                        continue
                    await record_error(
                        seg,
                        f"Voice synthesis timed out after {TTS_SEGMENT_TIMEOUT:.0f}s.",
                        kind="timeout",
                    )
                    return
                except Exception as exc:
                    await record_error(
                        seg,
                        str(exc),
                        kind=getattr(exc, "kind", "other") or "other",
                    )
                    return
        finally:
            await gate.release()
        if not path:
            await record_error(seg, "No audio was generated.", kind="other")
            return
        if not duration or duration <= 0:
            await record_error(
                seg, "Generated audio has no measurable duration.", kind="other"
            )
            return
        # Success checkpoint goes through the write batch (flushed every
        # TTS_DB_BATCH_SIZE completions and at stage end).
        await _queue_write(
            seg["id"],
            {"tts_path": path, "tts_duration": duration, "tts_status": "ready"},
        )
        seg["tts_path"] = path
        seg["tts_duration"] = duration
        seg["tts_status"] = "ready"
        if not _fits_window(seg, duration, windows):
            overlong.append(seg)
        else:
            state["done"] += 1
        async with lock:
            state["processed"] += 1
        await _report_progress()

    if state["processed"]:
        await _report_progress()
    await asyncio.gather(*(worker(seg) for seg in pending))
    # Flush any batched checkpoints before the quota/cancel checks below,
    # so a pause or cancel never loses completed segments.
    await _flush_writes()
    if pid in cancelled:
        raise asyncio.CancelledError
    if quota_hit.is_set():
        # Rate limiting pauses the job (jobs.py catches TTSRateLimitError and
        # stores TTS_QUOTA + retry_after) instead of failing the stage.
        raise TTSRateLimitError(
            "Edge TTS rate limit exceeded during voice synthesis",
            retry_after=quota_retry_after[0],
        )
    if errors:
        # Skip-and-flag: failed segments keep a "tts_failed" flag (and any
        # previous audio) and the stage still completes so later stages run.
        # The export gate reports the missing audio instead of this stage
        # failing the whole job.
        LOGGER.warning(
            "Voice synthesis failed for %d/%d segment(s); flagged as tts_failed: %s",
            len(errors),
            total,
            "; ".join(f"segment {idx + 1}: {error}" for idx, error, _kind in errors[:5]),
        )

    for segment in {item["id"]: item for item in overlong}.values():
        window = windows.get(segment["idx"], _slot_duration(segment))
        duration = float(segment.get("tts_duration") or 0)
        reason = (
            f"Speech is {duration:.2f}s for a {window:.2f}s window. The full "
            "line is kept and time-compressed during export instead of being "
            "shortened or cut."
        )
        # Clear ONLY the kind this branch owns (too_long) before re-adding
        # it: the old clear_segment_flags() wiped every flag on the line,
        # including tts_failed and translation flags from earlier stages.
        clear_segment_flags_by_kind(segment["id"], {"too_long"})
        add_flag(segment["id"], pid, "too_long", reason)
        if segment.get("tts_status") == "ready":
            state["done"] += 1
    # Summarise the run for the caller (export auto-fix needs to know WHY
    # the voice is still missing, not just that the stage "completed"):
    # jobs.py ignores the return value, so this is backwards-compatible.
    errors_by_kind: dict[str, int] = {}
    for _idx, _error, kind in errors:
        errors_by_kind[kind] = errors_by_kind.get(kind, 0) + 1
    summary = {
        "done": state["done"],
        "failed": len(errors),
        "errors_by_kind": errors_by_kind,
        "first_error": errors[0][1] if errors else None,
        # Effective Edge concurrency at the end of the run: the adaptive
        # gate may have halved it after repeated timeouts (8 -> 4 -> 2
        # -> 1). The auto-fix panel reports this so the user can see the
        # run slowed itself down instead of hammering a slow connection.
        "final_concurrency": gate.current_limit,
    }
    await report(100)
    return summary
