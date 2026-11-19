"""Chunk planning, timestamp offsetting and overlap de-duplication."""
from __future__ import annotations

import difflib
from typing import Any, Iterable

import config


def plan_chunks(
    duration: float,
    chunk_seconds: int | None = None,
    overlap: float | None = None,
) -> list[dict[str, Any]]:
    """Split a long video into overlapping windows with global timestamps."""
    chunk_seconds = max(30, int(chunk_seconds or config.CHUNK_SECONDS))
    overlap = max(0.0, float(overlap if overlap is not None else config.CHUNK_OVERLAP))
    if overlap >= chunk_seconds:
        overlap = chunk_seconds / 2
    if not duration or duration <= 0:
        return []
    chunks: list[dict[str, Any]] = []
    start = 0.0
    idx = 0
    while start < duration:
        end = min(float(duration), start + chunk_seconds)
        chunks.append(
            {
                "idx": idx,
                "start": round(start, 3),
                "end": round(end, 3),
                "offset": round(start, 3),
                "duration": round(end - start, 3),
            }
        )
        if end >= duration:
            break
        start = end - overlap
        idx += 1
    return chunks


def _normalize(text: str) -> str:
    return "".join((text or "").split()).lower()


def _similar(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    return difflib.SequenceMatcher(None, _normalize(a), _normalize(b)).ratio()


def merge_chunk_segments(
    per_chunk: Iterable[tuple[dict[str, Any], list[dict[str, Any]]]],
    *,
    overlap: float | None = None,
    duration: float | None = None,
    similarity: float = 0.82,
) -> list[dict[str, Any]]:
    """Offset chunk-relative segments to global time and remove overlap dupes."""
    overlap = max(0.0, float(overlap if overlap is not None else config.CHUNK_OVERLAP))
    merged: list[dict[str, Any]] = []

    for chunk, segments in per_chunk:
        offset = float(chunk.get("offset", chunk.get("start", 0.0)))
        for seg in segments:
            gstart = round(offset + float(seg.get("start", 0.0)), 3)
            gend = round(offset + float(seg.get("end", 0.0)), 3)
            text = (seg.get("text") or "").strip()
            if not text or gend <= gstart:
                continue
            if duration is not None:
                gstart = min(gstart, float(duration))
                gend = min(gend, float(duration))
            if gend <= gstart:
                continue

            duplicate = False
            for existing in reversed(merged[-40:]):
                time_overlap = min(gend, existing["end"]) - max(gstart, existing["start"])
                near = abs(gstart - existing["start"]) <= overlap + 0.5
                # Cheap time test first: difflib similarity is the expensive
                # part and can only matter when the two lines can overlap.
                if time_overlap <= 0 and not near:
                    continue
                same_text = _similar(text, existing["text"]) >= similarity
                if same_text:
                    duplicate = True
                    # Keep the earliest start / latest end for the same line.
                    existing["start"] = min(existing["start"], gstart)
                    existing["end"] = max(existing["end"], gend)
                    break
            if not duplicate:
                merged.append({"start": gstart, "end": gend, "text": text})

    merged.sort(key=lambda s: (s["start"], s["end"]))
    for i, seg in enumerate(merged):
        seg["idx"] = i
    return merged
