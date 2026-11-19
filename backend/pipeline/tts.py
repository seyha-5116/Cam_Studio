"""Stage 8 - Khmer voice synthesis with duration fitting."""
from __future__ import annotations

import asyncio
import bisect
import logging
import random
from pathlib import Path

import config
from db import (
    add_flag,
    clear_segment_flags,
    get_segments,
    get_settings,
    get_speakers,
    update_segment,
    update_speaker,
)
from pipeline.base import Reporter, project_dir, tts_dir
from providers import media, tts_edge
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
TTS_CONCURRENCY = 4
TTS_MAX_ATTEMPTS = 5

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


async def synthesize_one(
    project_id: str,
    segment: dict,
    voice: str,
    preset: str,
    settings: dict,
) -> tuple[str | None, float | None]:
    """Generate audio for one segment; return (media path, duration)."""
    text = (segment.get("text_km_final") or segment.get("text_km_draft") or "").strip()
    if not text:
        return None, None
    out_dir = tts_dir(project_id)
    idx = segment["idx"]
    provider = (settings.get("tts_provider") or "edge").lower()
    params = PRESET_PARAMS.get(preset, PRESET_PARAMS["adult"])
    slot = max(0.5, float(segment["end"]) - float(segment["start"]))

    if provider == "edge" and tts_edge.available():
        mp3 = out_dir / f"seg_{idx}.mp3"
        duration: float | None = None
        for attempt in range(TTS_MAX_ATTEMPTS):
            ok = await tts_edge.synthesize(
                text, voice, mp3, rate=params["rate"], pitch=params["pitch"]
            )
            if not ok:
                if attempt + 1 < TTS_MAX_ATTEMPTS:
                    delay = min(8.0, 1.0 * (2**attempt)) + random.uniform(0.0, 0.35)
                    await asyncio.sleep(delay)
                continue
            duration = await asyncio.to_thread(media.clip_duration, mp3)
            if duration and duration > slot * MAX_STRETCH:
                faster = _faster_rate(params["rate"])
                faster_ok = await tts_edge.synthesize(
                    text, voice, mp3, rate=faster, pitch=params["pitch"]
                )
                if faster_ok:
                    faster_duration = await asyncio.to_thread(media.clip_duration, mp3)
                    if faster_duration is not None:
                        duration = faster_duration
            break
        if duration is not None:
            wav = out_dir / f"seg_{idx}.wav"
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

    if not config.DEMO_ENABLED:
        raise RuntimeError(
            "ការបង្កើតសំឡេងបរាជ័យ៖ edge-tts មិនអាចភ្ជាប់បាន។ សូមពិនិត្យអ៊ីនធឺណិត ឬព្យាយាមម្តងទៀត។"
        )
    wav = out_dir / f"seg_{idx}.wav"
    make_demo_tone(
        wav, duration=slot, voice=voice
    )
    return rel_path(project_id, wav), slot


def _faster_rate(rate: str) -> str:
    del rate
    return "+50%"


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


async def run(project: dict, report: Reporter) -> None:
    pid = project["id"]
    settings = get_settings()
    segments = [s for s in get_segments(pid) if not s.get("non_dialogue")]
    speakers = {s["id"]: s for s in get_speakers(pid)}
    if not segments:
        await report(100)
        return

    unassigned = [
        segment for segment in segments if segment.get("speaker_id") not in speakers
    ]
    if unassigned:
        raise RuntimeError(
            f"{len(unassigned)} dialogue segments have no identified speaker. "
            "Correct the speaker assignments before voice synthesis."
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
    errors: list[tuple[int, str]] = []
    overlong: list[dict] = []
    windows = segment_windows(segments)
    lock = asyncio.Lock()
    sem = asyncio.Semaphore(TTS_CONCURRENCY)
    total = len(segments)
    pending = []
    project_root = project_dir(pid).parent.parent
    for seg in segments:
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
                        update_segment(
                            seg["id"],
                            tts_path=normalized,
                            tts_duration=measured,
                            tts_status="ready",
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
                    update_segment(seg["id"], tts_duration=duration)
                    seg["tts_duration"] = duration
            if _fits_window(seg, duration, windows):
                state["done"] += 1
                state["processed"] += 1
            else:
                overlong.append(seg)
        else:
            pending.append(seg)

    async def record_error(seg: dict, error: str) -> None:
        update_segment(
            seg["id"], tts_path=None, tts_duration=None, tts_status="error"
        )
        seg["tts_path"] = None
        seg["tts_duration"] = None
        seg["tts_status"] = "error"
        async with lock:
            errors.append((seg["idx"], error))
            state["processed"] += 1
            await report(5 + state["processed"] / total * 75)

    async def worker(seg: dict) -> None:
        async with sem:
            speaker = speakers.get(seg.get("speaker_id") or "", {})
            voice = _voice_for_speaker(speaker, settings)
            preset = speaker.get("preset") or "adult"
            update_segment(
                seg["id"],
                tts_path=None,
                tts_duration=None,
                tts_status="synthesizing",
            )
            try:
                path, duration = await synthesize_one(pid, seg, voice, preset, settings)
            except Exception as exc:
                await record_error(seg, str(exc))
                return
            if not path:
                await record_error(seg, "No audio was generated.")
                return
            if not duration or duration <= 0:
                await record_error(seg, "Generated audio has no measurable duration.")
                return
            update_segment(
                seg["id"],
                tts_path=path,
                tts_duration=duration,
                tts_status="ready",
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
                await report(5 + state["processed"] / total * 75)

    if state["processed"]:
        await report(5 + state["processed"] / total * 75)
    await asyncio.gather(*(worker(seg) for seg in pending))
    if errors:
        first_idx, first_error = errors[0]
        raise RuntimeError(
            f"Voice synthesis failed for {len(errors)}/{total} segments. "
            f"First error at segment {first_idx + 1}: {first_error}"
        )

    for segment in {item["id"]: item for item in overlong}.values():
        window = windows.get(segment["idx"], _slot_duration(segment))
        duration = float(segment.get("tts_duration") or 0)
        reason = (
            f"Speech is {duration:.2f}s for a {window:.2f}s window. The full "
            "line is kept and time-compressed during export instead of being "
            "shortened or cut."
        )
        clear_segment_flags(segment["id"])
        add_flag(segment["id"], pid, "too_long", reason)
        if segment.get("tts_status") == "ready":
            state["done"] += 1
    await report(100)
