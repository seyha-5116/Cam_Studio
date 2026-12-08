"""Stage 5 - natural Khmer refinement (batched, with honest fallback)."""
from __future__ import annotations

import asyncio
import json
import logging
import re

import config
from db import (
    add_version,
    clear_segment_flags,
    get_glossary,
    get_segments,
    get_settings,
    update_segment,
)
from pipeline.base import Reporter, clean_foreign_script, style_text
from providers import llm
from providers.llm_errors import LLMError

LOGGER = logging.getLogger(__name__)
KHMER_RE = re.compile(r"[\u1780-\u17ff]")
FOREIGN_SCRIPT_RE = re.compile(r"[\u0e00-\u0eff\u0980-\u09ff\u1200-\u137f\u3400-\u9fff]")
BATCH = config.LLM_BATCH_SIZE
CONTEXT = 3

SYSTEM = (
    "You are a Khmer dubbing script editor. Rewrite each target line so it sounds "
    "natural in conversational Khmer and fits the indicated spoken duration. Rules:\n"
    "- Use the Chinese source and surrounding dialogue to preserve meaning, "
    "references, tone, and conversational flow.\n"
    "- Never change facts, names, numbers, or glossary terms; do not add information.\n"
    "- Prefer concise natural phrasing over literal wording; avoid filler and "
    "unnecessary repetition while preserving the core meaning.\n"
    "- Context lines are for reference only. Return only target ids, without "
    "merging or dropping target lines.\n"
    "- Output strict JSON only: {\"lines\": {\"<id>\": \"<Khmer line>\"}}.\n"
    "- Use correct Khmer spelling and grammar; never romanize. Never include Thai, Lao, or Bengali characters."
)

STYLE_HINT = {
    "drama": "emotional TV drama dialogue",
    "short_drama": "short-form romance drama, punchy emotional dialogue",
    "comedy": "light, playful comedy dialogue",
    "news": "neutral, formal news delivery",
    "education": "clear, friendly educational narration",
    "default": "natural everyday conversation",
}


def _parse(reply: str | None, batch: list[dict]) -> dict[int, str] | None:
    data = llm.repair_json(reply or "")
    if not isinstance(data, dict):
        return None
    raw = data.get("lines") if isinstance(data.get("lines"), dict) else data
    if not isinstance(raw, dict):
        return None
    result: dict[int, str] = {}
    for seg in batch:
        value = raw.get(str(seg["idx"])) or raw.get(seg["idx"])
        if not isinstance(value, str):
            return None
        text = clean_foreign_script(value.strip().strip('"“”'))
        if not text or not KHMER_RE.search(text) or FOREIGN_SCRIPT_RE.search(text):
            return None
        result[seg["idx"]] = text
    return result


async def _refine_batch(
    batch: list[dict],
    style: str,
    gloss: str,
    settings: dict,
    context_before: list[dict] | None = None,
    context_after: list[dict] | None = None,
) -> dict[int, str] | None:
    def line_data(seg: dict, text: str) -> dict:
        return {
            "id": seg["idx"],
            "zh": seg.get("text_zh") or "",
            "km": text,
            "duration_seconds": round(
                max(0.25, float(seg.get("end", 0)) - float(seg.get("start", 0))),
                1,
            ),
        }

    before = context_before or []
    after = context_after or []
    target_lines = [
        line_data(seg, seg.get("text_km_final") or seg.get("text_km_draft") or "")
        for seg in batch
    ]
    prompt = (
        f"Tone: {STYLE_HINT.get(style, STYLE_HINT['default'])}\n"
        + ("Glossary (use exactly):\n" + gloss + "\n\n" if gloss else "")
        + (
            "Surrounding dialogue (context only; do not return these ids):\n"
            + "\n".join(
                json.dumps(
                    line_data(
                        seg,
                        seg.get("text_km_final") or seg.get("text_km_draft") or "",
                    ),
                    ensure_ascii=False,
                )
                for seg in before + after
            )
            + "\n\n"
            if before or after
            else ""
        )
        + "Target lines to refine (return only these ids):\n"
        + "\n".join(json.dumps(line, ensure_ascii=False) for line in target_lines)
    )
    refined = _parse(await llm.complete(prompt, SYSTEM, settings), batch)
    if refined is None:
        refined = _parse(
            await llm.complete(
                prompt + "\n\nReturn strict JSON only, every id present.",
                SYSTEM,
                settings,
            ),
            batch,
        )
    if refined is not None or len(batch) == 1:
        return refined

    midpoint = len(batch) // 2
    left = await _refine_batch(
        batch[:midpoint],
        style,
        gloss,
        settings,
        before,
        (batch[midpoint:] + after)[:CONTEXT],
    )
    right = await _refine_batch(
        batch[midpoint:],
        style,
        gloss,
        settings,
        (before + batch[:midpoint])[-CONTEXT:],
        after,
    )
    if left is None or right is None:
        return None
    return {**left, **right}


async def run(project: dict, report: Reporter) -> None:
    pid = project["id"]
    settings = get_settings()
    all_segments = [s for s in get_segments(pid) if not s.get("non_dialogue")]
    segments = [s for s in all_segments if not s.get("locked")]
    style = project.get("style") or "default"
    live = llm.is_live(settings)
    glossary = get_glossary(pid)
    gloss = "\n".join(f"{g['term']} => {g['translation']}" for g in glossary)
    positions = {seg["idx"]: index for index, seg in enumerate(all_segments)}

    total = len(segments)
    done = 0
    # Identical (Chinese source, Khmer draft) pairs refine identically: keep
    # one representative per pair and copy its refined text to the duplicates
    # instead of paying an LLM batch for each repeated line.
    representatives: list[dict] = []
    dup_map: dict[int, list[dict]] = {}
    seen_pair: dict[tuple[str, str], dict] = {}
    for seg in segments:
        key = (
            (seg.get("text_zh") or "").strip(),
            (seg.get("text_km_final") or seg.get("text_km_draft") or "").strip(),
        )
        rep = seen_pair.get(key)
        if rep is None:
            seen_pair[key] = seg
            representatives.append(seg)
        else:
            dup_map.setdefault(rep["idx"], []).append(seg)

    ranges = [(start, min(len(representatives), start + BATCH)) for start in range(0, len(representatives), BATCH)]
    concurrency = min(
        config.LLM_CONCURRENCY,
        2 if (settings.get("llm_provider") or "").lower() == "ollama" else config.LLM_CONCURRENCY,
    )
    semaphore = asyncio.Semaphore(concurrency)

    async def refine_range(start: int, end: int):
        batch = representatives[start:end]
        if batch:
            first = positions[batch[0]["idx"]]
            last = positions[batch[-1]["idx"]] + 1
            context_before = all_segments[max(0, first - CONTEXT) : first]
            context_after = all_segments[last : last + CONTEXT]
        else:
            context_before = []
            context_after = []
        if batch and all(
            seg.get("refined")
            and KHMER_RE.search(seg.get("text_km_final") or "")
            and not FOREIGN_SCRIPT_RE.search(seg.get("text_km_final") or "")
            for seg in batch
        ):
            refined = {seg["idx"]: seg["text_km_final"] for seg in batch}
        elif live:
            try:
                refined = await _refine_batch(
                    batch, style, gloss, settings, context_before, context_after
                )
            except LLMError as exc:
                # An LLMError from llm.complete used to propagate and fail
                # the whole stage. Catch it per batch and fall back to
                # style_text for that batch, exactly like the existing
                # `refined is None` (bad JSON) path below.
                LOGGER.warning(
                    "Refine batch %s-%s failed (%s); falling back to style_text",
                    batch[0]["idx"] + 1 if batch else "?",
                    batch[-1]["idx"] + 1 if batch else "?",
                    exc,
                )
                refined = None
        else:
            refined = None
        return batch, refined

    async def guarded_refine(start: int, end: int):
        async with semaphore:
            return await refine_range(start, end)

    tasks = [asyncio.create_task(guarded_refine(start, end)) for start, end in ranges]
    try:
        for task in asyncio.as_completed(tasks):
            batch, refined = await task
            resolved_dups = 0
            for seg in batch:
                original = seg.get("text_km_final") or seg.get("text_km_draft") or ""
                if refined:
                    text = refined.get(seg["idx"])
                elif FOREIGN_SCRIPT_RE.search(original):
                    draft = seg.get("text_km_draft") or ""
                    text = draft if KHMER_RE.search(draft) and not FOREIGN_SCRIPT_RE.search(draft) else ""
                else:
                    text = style_text(original, style)
                if text is None:
                    text = original
                text = clean_foreign_script(text)
                fields = {"text_km_final": text, "refined": 1}
                if text != (seg.get("text_km_final") or ""):
                    fields.update(tts_path=None, tts_duration=None, tts_status="pending")
                    clear_segment_flags(seg["id"])
                if any(seg.get(key) != value for key, value in fields.items()):
                    update_segment(seg["id"], **fields)
                if text != original:
                    add_version(seg["id"], "refine", text)
                seg["text_km_final"] = text
                # Duplicates share this representative's refined text.
                for dup in dup_map.get(seg["idx"], []):
                    dup_original = dup.get("text_km_final") or dup.get("text_km_draft") or ""
                    dup_fields = {"text_km_final": text, "refined": 1}
                    if text != (dup.get("text_km_final") or ""):
                        dup_fields.update(tts_path=None, tts_duration=None, tts_status="pending")
                        clear_segment_flags(dup["id"])
                    if any(dup.get(key) != value for key, value in dup_fields.items()):
                        update_segment(dup["id"], **dup_fields)
                    if text != dup_original:
                        add_version(dup["id"], "refine", text)
                    dup["text_km_final"] = text
                    resolved_dups += 1
            done += len(batch) + resolved_dups
            await report(
                done / total * 100 if total else 100,
                items_done=done,
                items_total=total,
                substage="AI refinement",
            )
    except BaseException:
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise
    await report(100)
