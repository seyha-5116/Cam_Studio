"""Small audio / subtitle helpers that do not require FFmpeg."""
from __future__ import annotations

import math
import struct
import wave
from pathlib import Path

SAMPLE_RATE = 22050


def make_demo_tone(path: Path, duration: float = 2.0, voice: str = "") -> Path:
    """Create a soft, voice-like placeholder clip for demo mode."""
    path.parent.mkdir(parents=True, exist_ok=True)
    duration = max(0.6, min(float(duration), 30.0))
    frames = int(SAMPLE_RATE * duration)
    base = 196.0 if "Piseth" in voice else 262.0
    with wave.open(str(path), "w") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(SAMPLE_RATE)
        data = bytearray()
        for i in range(frames):
            t = i / SAMPLE_RATE
            fade = min(1.0, t / 0.08, (duration - t) / 0.12)
            fade = max(0.0, fade)
            vibrato = 1.0 + 0.012 * math.sin(2 * math.pi * 5.2 * t)
            sample = (
                0.16 * math.sin(2 * math.pi * base * vibrato * t)
                + 0.07 * math.sin(2 * math.pi * base * 2.01 * t)
                + 0.03 * math.sin(2 * math.pi * base * 3.02 * t)
            )
            sample *= fade * 0.55
            data.extend(struct.pack("<h", int(sample * 32767)))
        wav.writeframes(bytes(data))
    return path


def _time_pair(seg: dict) -> tuple[float, float] | None:
    """Return (start, end) seconds, or None when a segment has no usable times.

    A segment with a missing or non-numeric timestamp must never kill a
    whole export with a bare 500: it is skipped here and reported by the
    coverage check instead.
    """
    try:
        start = float(seg.get("start"))
        end = float(seg.get("end"))
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(start) and math.isfinite(end)) or end < start:
        return None
    return start, end


def write_srt(path: Path, segments: list[dict], field: str = "text_km_final") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)

    def stamp(value: float) -> str:
        value = max(0.0, float(value))
        hours = int(value // 3600)
        minutes = int((value % 3600) // 60)
        seconds = int(value % 60)
        millis = int(round((value - int(value)) * 1000))
        if millis == 1000:
            seconds += 1
            millis = 0
        return f"{hours:02d}:{minutes:02d}:{seconds:02d},{millis:03d}"

    lines: list[str] = []
    visible = [seg for seg in segments if not seg.get("non_dialogue")]
    cue_no = 0
    for seg in visible:
        text = (seg.get(field) or seg.get("text_km_draft") or "").strip()
        if not text:
            continue
        times = _time_pair(seg)
        if times is None:
            continue
        cue_no += 1
        lines.append(str(cue_no))
        lines.append(f"{stamp(times[0])} --> {stamp(times[1])}")
        lines.append(text)
        lines.append("")
    path.write_text("\n".join(lines), encoding="utf-8")
    return path


def write_vtt(path: Path, segments: list[dict], field: str = "text_km_final") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)

    def stamp(value: float) -> str:
        value = max(0.0, float(value))
        hours = int(value // 3600)
        minutes = int((value % 3600) // 60)
        seconds = int(value % 60)
        millis = int(round((value - int(value)) * 1000))
        if millis == 1000:
            seconds += 1
            millis = 0
        return f"{hours:02d}:{minutes:02d}:{seconds:02d}.{millis:03d}"

    lines = ["WEBVTT", ""]
    visible = [seg for seg in segments if not seg.get("non_dialogue")]
    cue_no = 0
    for seg in visible:
        text = (seg.get(field) or seg.get("text_km_draft") or "").strip()
        if not text:
            continue
        times = _time_pair(seg)
        if times is None:
            continue
        cue_no += 1
        lines.append(str(cue_no))
        lines.append(f"{stamp(times[0])} --> {stamp(times[1])}")
        lines.append(text)
        lines.append("")
    path.write_text("\n".join(lines), encoding="utf-8")
    return path
