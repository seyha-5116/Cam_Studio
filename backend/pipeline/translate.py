"""Stage 4 - movie-aware translation into Khmer."""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re

import config
from db import (
    add_flag,
    completed_translate_batch_indices,
    get_glossary,
    get_segments,
    get_settings,
    get_speakers,
    refresh_project_counts,
    save_translate_batch,
    set_glossary,
    update_segment,
)
from pipeline.base import Reporter, clean_foreign_script, simulate
from pipeline.demo_data import SCRIPT
from providers import llm, provider_registry

BATCH = config.LLM_BATCH_SIZE
# P1: batches of 30-60 sentences, with the previous 3-5 lines as context.
# The batch size is read from settings (llm_batch_size, clamped 30-60)
# at run time; CONTEXT=5 is the context window on each side.
CONTEXT = 5
# Prompt version: part of every batch checkpoint hash, so a prompt change
# invalidates old checkpoints instead of reusing stale translations.
PROMPT_VERSION = "p1-v1"
LOGGER = logging.getLogger(__name__)
KHMER_RE = re.compile(r"[\u1780-\u17ff]")
FOREIGN_SCRIPT_RE = re.compile(r"[\u0e00-\u0eff\u0980-\u09ff\u1200-\u137f\u3400-\u9fff]")

STYLE_HINT = {
    "drama": "emotional TV drama",
    "short_drama": "short-form romance drama",
    "comedy": "light comedy",
    "news": "neutral news",
    "education": "clear educational",
    "default": "natural everyday conversation",
}

SYSTEM = (
    "You are a professional Mandarin-to-Khmer dubbing translator. Translate each "
    "target line faithfully into concise, natural spoken Khmer that fits its "
    "indicated duration. Rules:\n"
    "- Keep exact segment ids; never add, remove, merge, or reorder lines.\n"
    "- Preserve the identity of names, numbers, and places. Use glossary terms; "
    "for names without a Khmer glossary entry, transliterate them into Khmer "
    "script instead of copying Chinese characters.\n"
    "- Match the speaker's gender, age, relationship and the requested genre.\n"
    "- Preserve the core meaning, but prefer short conversational phrasing over "
    "a word-for-word translation; avoid filler and unnecessary repetition.\n"
    "- Use context lines to keep references and replies coherent, but return "
    "translations only for lines marked target=true.\n"
    "- Use correct Khmer spelling and grammar; never romanize.\n"
    "- Use Khmer script only for translated text; never include Thai, Lao, or Bengali characters.\n"
    "- Reply with strict JSON only: {\"segments\": {\"<id>\": \"<Khmer line>\"}}."
)

SINGLE_LINE_SYSTEM = (
    "You are a professional Mandarin-to-Khmer translator. Translate the one "
    "marked target line into concise, natural spoken Khmer that fits its "
    "duration. Use nearby lines only for context. Preserve identity of names; "
    "render names in Khmer script, not Chinese characters. Output only the "
    "Khmer translation, with no JSON, labels, quotation marks, or explanation."
)

KHMER_ONLY_CLEANUP_SYSTEM = (
    "You edit Khmer subtitles. Rewrite the supplied draft as natural Khmer, "
    "preserving its meaning. Replace every Chinese, Japanese, Korean, Thai, "
    "Lao, or Bengali character with a Khmer translation or phonetic spelling. "
    "The output must contain Khmer script and no characters from those scripts. "
    "Output only the corrected Khmer sentence, with no labels or explanation."
)

GLOSSARY_SYSTEM = (
    "Extract recurring character names, place names and special terms from the "
    "Chinese transcript. Reply with strict JSON only: "
    "{\"terms\": [{\"term\": \"中文\", \"translation\": \"ខ្មែរ\"}]}. "
    "Use correct Khmer spelling. Maximum 40 entries."
)


def _missing_translation_reason(idx: int) -> str:
    """Khmer flag reason for a line that could not be translated."""
    return (
        f"ការបកប្រែបរាជ័យនៅប្រយោគ {idx + 1}។ "
        "សូមពិនិត្យ AI provider ឬព្យាយាមម្តងទៀត។"
    )


def _valid_map(data, segments) -> dict[int, str] | None:
    result = _partial_map(data, segments)
    if result is None or len(result) != len(segments):
        return None
    return result


def _partial_map(data, segments) -> dict[int, str] | None:
    if not isinstance(data, dict):
        return None
    raw = data.get("segments") if isinstance(data.get("segments"), dict) else data
    if not isinstance(raw, dict):
        return None
    result: dict[int, str] = {}
    for seg in segments:
        value = raw.get(str(seg["idx"])) or raw.get(seg["idx"])
        if not isinstance(value, str):
            continue
        text = value.strip().strip('"“”')
        if not text or not KHMER_RE.search(text) or FOREIGN_SCRIPT_RE.search(text):
            continue
        result[seg["idx"]] = text
    return result or None


def _cleaned_partial_map(data, segments) -> dict[int, str] | None:
    if not isinstance(data, dict):
        return None
    raw = data.get("segments") if isinstance(data.get("segments"), dict) else data
    if not isinstance(raw, dict):
        return None
    cleaned = {
        key: clean_foreign_script(value) if isinstance(value, str) else value
        for key, value in raw.items()
    }
    return _partial_map({"segments": cleaned}, segments)


def _cleaned_valid_map(data, segments) -> dict[int, str] | None:
    result = _cleaned_partial_map(data, segments)
    if result is None or len(result) != len(segments):
        return None
    return result


async def _extract_glossary(segments, settings) -> None:
    if get_glossary_for(segments):
        LOGGER.info("Translation glossary cache hit for project %s", segments[0]["project_id"])
        return
    transcript = "\n".join(s["text_zh"] for s in segments if s.get("text_zh"))[:12000]
    if not transcript:
        return
    reply = await llm.complete(transcript, GLOSSARY_SYSTEM, settings)
    data = llm.repair_json(reply or "")
    if not isinstance(data, dict):
        return
    terms = data.get("terms") or data.get("glossary") or []
    entries = []
    for item in terms if isinstance(terms, list) else []:
        if not isinstance(item, dict):
            continue
        term = str(item.get("term") or "").strip()
        translation = str(item.get("translation") or "").strip()
        if term and translation and KHMER_RE.search(translation) and not FOREIGN_SCRIPT_RE.search(translation):
            entries.append({"term": term, "translation": translation})
    if entries:
        set_glossary(segments[0]["project_id"], entries[:40])


def get_glossary_for(segments) -> list[dict[str, str]]:
    if not segments:
        return []
    return get_glossary(segments[0]["project_id"])


def _batch_size(settings: dict) -> int:
    """Translate batch size from settings, clamped to 30-60 (P1)."""
    try:
        size = int(settings.get("llm_batch_size") or BATCH)
    except (TypeError, ValueError):
        size = BATCH
    return max(30, min(60, size))


def _batch_source_hash(
    batch: list[dict], *, provider: str, model: str
) -> str:
    """Hash of source text + provider + model + prompt version (P1).

    A checkpoint only counts as done when this hash still matches, so a
    changed prompt, provider, or model re-translates instead of reusing
    stale text."""
    raw = "\x1f".join(
        [provider, model, PROMPT_VERSION]
        + [f"{seg['idx']}:{(seg.get('text_zh') or '').strip()}" for seg in batch]
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _prompt(project, segments, speakers, glossary, target_ids) -> str:
    by_id = {s["id"]: s for s in speakers}
    gloss = "\n".join(f"{g['term']} => {g['translation']}" for g in glossary)
    lines = []
    window_speakers: list[str] = []
    for seg in segments:
        speaker = by_id.get(seg.get("speaker_id") or "", {})
        label = speaker.get("label") or "unknown"
        if label not in window_speakers:
            window_speakers.append(label)
        lines.append(
            json.dumps(
                {
                    "id": seg["idx"],
                    "target": seg["idx"] in target_ids,
                    "zh": seg["text_zh"],
                    "duration_seconds": round(
                        max(0.25, float(seg.get("end", 0)) - float(seg.get("start", 0))),
                        1,
                    ),
                    "speaker": label,
                    "gender": speaker.get("gender") or "unknown",
                    "age": speaker.get("age_group") or "adult",
                },
                ensure_ascii=False,
            )
        )
    genre = STYLE_HINT.get(project.get("style") or "drama", "natural everyday conversation")
    # P1 context: scene summary (genre + who is speaking in this window)
    # travels with every batch so a batch never translates blind.
    scene = (
        f"Scene: {genre} ({project.get('style') or 'drama'}). "
        f"Speakers in this window: {', '.join(window_speakers) or 'unknown'}. "
        "Keep each speaker's way of speaking consistent across the scene."
    )
    return (
        f"Genre: {genre}\n"
        + scene + "\n"
        + ("Glossary (use exactly):\n" + gloss + "\n\n" if gloss else "")
        + "Lines:\n"
        + "\n".join(lines)
    )


async def _translate_batch(
    project: dict,
    segments: list[dict],
    start: int,
    end: int,
    speakers: list[dict],
    glossary: list[dict],
    settings: dict,
) -> dict[int, str]:
    batch = segments[start:end]
    window = segments[max(0, start - CONTEXT) : min(len(segments), end + CONTEXT)]
    prompt = _prompt(
        project,
        window,
        speakers,
        glossary,
        {seg["idx"] for seg in batch},
    )
    reply = await llm.complete(prompt, SYSTEM, settings)
    mapping = _cleaned_valid_map(llm.repair_json(reply or ""), batch)
    if mapping is not None:
        return mapping

    retry_prompt = (
        prompt
        + "\n\nReturn strict JSON only. Translate every line into Khmer using Khmer "
        "script (U+1780–U+17FF), not Thai or Bengali. Keep every segment id."
    )
    reply = await llm.complete(retry_prompt, SYSTEM, settings)
    mapping = _cleaned_valid_map(llm.repair_json(reply or ""), batch)
    if mapping is not None:
        return mapping

    if len(batch) > 1:
        midpoint = start + len(batch) // 2
        left = await _translate_batch(
            project, segments, start, midpoint, speakers, glossary, settings
        )
        right = await _translate_batch(
            project, segments, midpoint, end, speakers, glossary, settings
        )
        return {**left, **right}

    raise RuntimeError(
        f"ការបកប្រែបរាជ័យនៅប្រយោគ {batch[0]['idx'] + 1}។ "
        "សូមពិនិត្យ AI provider ឬព្យាយាមម្តងទៀត។"
    )


async def _translate_targets(
    project: dict,
    segments: list[dict],
    targets: list[dict],
    speakers: list[dict],
    glossary: list[dict],
    settings: dict,
    *,
    report: Reporter | None = None,
    done: int = 0,
    total: int = 1,
    _flag_missing: bool = True,
) -> dict[int, str]:
    """Repair only invalid lines, with nearby transcript lines as context.

    Lines still missing after every retry are flagged ``missing_translation``
    (and skipped) instead of raising: one untranslatable line must not abort
    the whole Translate stage. ``_flag_missing`` is False for the recursive
    split calls so the outermost call flags each missing line exactly once.
    """
    if not targets:
        return {}
    positions = {seg["idx"]: i for i, seg in enumerate(segments)}
    nearby: set[int] = set()
    for seg in targets:
        pos = positions[seg["idx"]]
        nearby.update(range(max(0, pos - CONTEXT), min(len(segments), pos + CONTEXT + 1)))
    window = [segments[pos] for pos in sorted(nearby)]
    target_ids = {seg["idx"] for seg in targets}
    prompt = _prompt(project, window, speakers, glossary, target_ids)
    async def call(batch: list[dict], attempt: int) -> dict[int, str] | None:
        ids = {seg["idx"] for seg in batch}
        batch_prompt = prompt if ids == target_ids else _prompt(project, window, speakers, glossary, ids)
        if report:
            first, last = batch[0]["idx"] + 1, batch[-1]["idx"] + 1
            await report(
                8 + done / max(1, total) * 92,
                items_done=done,
                items_total=total,
                substage=f"AI request · {first}-{last}" + (" retry" if attempt else ""),
                force=True,
            )
        if attempt:
            batch_prompt += "\n\nReturn strict JSON only. Include every target id and use Khmer script only."
        reply = await llm.complete(batch_prompt, SYSTEM, settings)
        return _cleaned_partial_map(llm.repair_json(reply or ""), batch)

    # Keep every valid response line even when a neighbor is malformed. Retry
    # and split only the lines that still fail Khmer-script validation.
    mapping = await call(targets, 0) or {}
    missing = [seg for seg in targets if seg["idx"] not in mapping]
    if missing:
        retried = await call(missing, 1) or {}
        mapping.update(retried)
        missing = [seg for seg in missing if seg["idx"] not in mapping]
    if missing and len(missing) > 1:
        midpoint = len(missing) // 2
        left = await _translate_targets(
            project, segments, missing[:midpoint], speakers, glossary, settings,
            report=report, done=done, total=total, _flag_missing=False,
        )
        mapping.update(left)
        missing = [seg for seg in missing if seg["idx"] not in mapping]
        if missing:
            right = await _translate_targets(
                project, segments, missing, speakers, glossary, settings,
                report=report, done=done, total=total, _flag_missing=False,
            )
            mapping.update(right)
            # Re-check after the right split: without this, lines the right
            # split recovered stay in the stale `missing` list and are then
            # flagged missing_translation (in the original code the stage
            # even raised naming one of them) even though their translation
            # is already in `mapping`. This is what named sentence #2946:
            # the line had been recovered by the split, but the stale list
            # still reported it missing.
            missing = [seg for seg in missing if seg["idx"] not in mapping]
    if missing:
        # Some model replies omit an id or wrap a single short line in prose,
        # even after the surrounding batch has been split down to one item.
        # Make one isolated, no-context request before failing the whole stage.
        if len(missing) == 1:
            seg = missing[0]
            target_position = positions[seg["idx"]]
            context_window = [
                segments[position]
                for position in range(
                    max(0, target_position - CONTEXT),
                    min(len(segments), target_position + CONTEXT + 1),
                )
            ]
            single_prompt = _prompt(
                project, context_window, speakers, glossary, {seg["idx"]}
            ) + "\nTranslate only the target=true line."
            reply = await llm.complete(single_prompt, SINGLE_LINE_SYSTEM, settings)
            # Prefer the requested plain Khmer line; accept a correctly keyed
            # JSON reply too in case the provider ignores the output format.
            plain = clean_foreign_script((reply or "").strip().strip('"“”` '))
            recovered = None
            if (
                plain
                and KHMER_RE.search(plain)
                and not FOREIGN_SCRIPT_RE.search(plain)
                and "{" not in plain
                and "}" not in plain
            ):
                recovered = {seg["idx"]: plain}
            if recovered is None:
                correction_prompt = (
                    single_prompt
                    + "\n\nRewrite your previous translation in Khmer script only. "
                    "Keep the meaning and natural dialogue. Convert any Chinese "
                    "name or phrase to Khmer phonetic spelling; do not leave "
                    "Chinese characters in the result.\nPrevious draft: "
                    + (reply or "")
                )
                corrected = await llm.complete(
                    correction_prompt, SINGLE_LINE_SYSTEM, settings
                )
                corrected_plain = clean_foreign_script((corrected or "").strip().strip('"“”` '))
                if corrected_plain and FOREIGN_SCRIPT_RE.search(corrected_plain):
                    corrected = await llm.complete(
                        "Clean this one subtitle draft. Replace every non-Khmer "
                        "script character with a natural Khmer translation or "
                        "Khmer phonetic spelling. Preserve meaning and output "
                        "only one Khmer sentence.\nDraft: " + corrected_plain,
                        KHMER_ONLY_CLEANUP_SYSTEM,
                        settings,
                    )
                corrected_plain = clean_foreign_script((corrected or "").strip().strip('"“”` '))
                if (
                    corrected_plain
                    and KHMER_RE.search(corrected_plain)
                    and not FOREIGN_SCRIPT_RE.search(corrected_plain)
                    and "{" not in corrected_plain
                    and "}" not in corrected_plain
                ):
                    recovered = {seg["idx"]: corrected_plain}
            if recovered is None:
                parsed_reply = llm.repair_json(corrected or reply or "")
                recovered = _cleaned_partial_map(parsed_reply, [seg])
                if recovered is None and isinstance(parsed_reply, dict):
                    raw_values = parsed_reply.get("segments", parsed_reply)
                    if isinstance(raw_values, dict):
                        candidates = [
                            clean_foreign_script(value.strip().strip('"“”'))
                            for value in raw_values.values()
                            if isinstance(value, str)
                            and KHMER_RE.search(value)
                            and not FOREIGN_SCRIPT_RE.search(value)
                        ]
                        if len(candidates) == 1:
                            recovered = {seg["idx"]: candidates[0]}
            if recovered:
                mapping.update(recovered)
                missing = [item for item in missing if item["idx"] not in mapping]
    if missing:
        # Skip-and-flag, like TTS: flag every line that is still missing
        # after all retries and continue with the rest, instead of aborting
        # the whole Translate stage for one bad line.
        if _flag_missing:
            for seg in missing:
                add_flag(
                    seg["id"],
                    project["id"],
                    "missing_translation",
                    _missing_translation_reason(seg["idx"]),
                )
            LOGGER.warning(
                "Translation: %d line(s) still missing after retries; "
                "flagged missing_translation: %s",
                len(missing),
                [seg["idx"] + 1 for seg in missing],
            )
    return mapping


async def _demo(project, report: Reporter) -> None:
    await simulate(report, 0.8, 0, 60)
    for seg in get_segments(project["id"]):
        text = SCRIPT[seg["idx"]]["km"] if seg["idx"] < len(SCRIPT) else ""
        update_segment(seg["id"], text_km_draft=text)
    await report(100)


async def run(project: dict, report: Reporter) -> None:
    pid = project["id"]
    settings = get_settings()
    segments = [s for s in get_segments(pid) if not s.get("non_dialogue")]
    if not segments:
        await report(100)
        return

    if not llm.is_live(settings):
        if config.DEMO_ENABLED:
            await _demo(project, report)
            return
        raise RuntimeError(
            "មិនអាចបកប្រែបានទេ៖ មិនទាន់កំណត់ AI provider។ "
            "សូមបើក Settings ហើយបញ្ចូល Gemini/Claude key ឬប្រើ Ollama ក្នុងម៉ាស៊ីន។"
        )

    speakers = get_speakers(pid)
    await _extract_glossary(segments, settings)
    glossary = get_glossary(pid)
    await report(8)

    total = len(segments)
    LOGGER.info("Translation started for project %s: %d dialogue lines", pid, total)
    done = 0
    concurrency = min(
        config.LLM_CONCURRENCY,
        2 if (settings.get("llm_provider") or "").lower() == "ollama" else config.LLM_CONCURRENCY,
    )
    semaphore = asyncio.Semaphore(concurrency)
    positions = {seg["idx"]: pos for pos, seg in enumerate(segments)}
    invalid: list[dict] = []

    # Validate each saved line independently so one bad subtitle does not make
    # the surrounding 30-line batch call the provider again.
    for seg in segments:
        # Editor corrections are written to text_km_final. If an older draft is
        # malformed but the corrected final is valid Khmer, promote that saved
        # correction into the draft cache instead of asking AI to redo it.
        saved_text = clean_foreign_script(seg.get("text_km_draft"))
        saved_map = _valid_map(
            {"segments": {str(seg["idx"]): saved_text}},
            [seg],
        )
        if saved_map is None:
            saved_text = clean_foreign_script(seg.get("text_km_final"))
        cached = _valid_map(
            {"segments": {str(seg["idx"]): saved_text}},
            [seg],
        )
        if cached is None:
            invalid.append(seg)
            continue
        text = cached[seg["idx"]]
        if text != (seg.get("text_km_draft") or ""):
            update_segment(seg["id"], text_km_draft=text)
            seg["text_km_draft"] = text

    # Identical source lines repeat constantly in movies ("是的", "什么?", ...).
    # Translate each distinct Chinese sentence once: reuse the validated
    # translation of an already-cached line, and translate only one
    # representative per distinct text among the lines still needing AI.
    known_text: dict[str, str] = {}
    for seg in segments:
        if seg not in invalid:
            text = (seg.get("text_zh") or "").strip()
            if text:
                known_text.setdefault(text, seg.get("text_km_draft") or "")
    still_invalid: list[dict] = []
    for seg in invalid:
        cached_text = known_text.get((seg.get("text_zh") or "").strip())
        if cached_text:
            if cached_text != (seg.get("text_km_draft") or ""):
                update_segment(seg["id"], text_km_draft=cached_text)
                seg["text_km_draft"] = cached_text
        else:
            still_invalid.append(seg)
    invalid = still_invalid
    representatives: list[dict] = []
    dup_map: dict[int, list[dict]] = {}
    seen_text: dict[str, dict] = {}
    for seg in invalid:
        text = (seg.get("text_zh") or "").strip()
        rep = seen_text.get(text)
        if rep is None:
            seen_text[text] = seg
            representatives.append(seg)
        else:
            dup_map.setdefault(rep["idx"], []).append(seg)

    done = total - len(invalid)
    await report(
        8 + done / total * 92,
        items_done=done,
        items_total=total,
        substage="saved translations checked",
        force=True,
    )

    # Group bad lines by nearby transcript windows. This preserves context but
    # avoids asking Gemini to regenerate good lines in every affected batch.
    # Only representatives are sent; duplicates copy the representative's
    # translation when its batch completes (see the as_completed loop).
    batch_size = _batch_size(settings)
    provider_name = str(settings.get("llm_provider") or "gemini").lower()
    model_name = provider_registry.model_for(provider_name, settings)
    window_size = batch_size * 8
    grouped: dict[int, list[dict]] = {}
    for seg in representatives:
        group = positions[seg["idx"]] // window_size
        grouped.setdefault(group, []).append(seg)
    all_batches: list[tuple[int, list[dict]]] = []
    for targets in grouped.values():
        for start in range(0, len(targets), batch_size):
            batch = targets[start : start + batch_size]
            if batch:
                # Positional index (segment position // batch size), NOT
                # the running number of this run's batches: a resume that
                # only re-queues later batches must address the same
                # checkpoint rows as the run that was killed.
                batch_index = positions[batch[0]["idx"]] // batch_size
                all_batches.append((batch_index, batch))
    # P2: batches already checkpointed as done (hash still matches) are
    # skipped without calling the provider again — this is what makes a
    # kill-mid-translation + resume cheap. A checkpoint only counts when
    # every target line already holds a valid Khmer draft.
    batch_hashes = {
        idx: _batch_source_hash(batch, provider=provider_name, model=model_name)
        for idx, batch in all_batches
    }
    checkpointed = completed_translate_batch_indices(pid, source_hashes=batch_hashes)
    pending: list[tuple[int, list[dict]]] = []
    skipped_batches = 0
    for idx, batch in all_batches:
        if idx in checkpointed and all(
            _valid_map(
                {"segments": {str(seg["idx"]): clean_foreign_script(seg.get("text_km_draft"))}},
                [seg],
            )
            is not None
            for seg in batch
        ):
            skipped_batches += 1
            done += len(batch) + sum(len(dup_map.get(seg["idx"], [])) for seg in batch)
            continue
        pending.append((idx, batch))

    LOGGER.warning(
        "Translation project %s: %d/%d lines cached; %d targeted AI batches remain "
        "(%d duplicate lines reuse a representative translation; "
        "%d batches skipped from checkpoints)",
        pid,
        done,
        total,
        len(pending),
        sum(len(dups) for dups in dup_map.values()),
        skipped_batches,
    )

    async def translate_targets(batch_index: int, targets: list[dict]):
        async with semaphore:
            async def report_batch_progress(
                pct: float,
                *,
                items_done: int | None = None,
                items_total: int | None = None,
                substage: str | None = None,
                force: bool = False,
            ) -> None:
                # Concurrent requests capture the initial `done` count. Clamp
                # their callbacks to the latest completed-batch count so the
                # progress card never moves backwards.
                current_done = max(done, items_done or 0)
                await report(
                    pct,
                    items_done=current_done,
                    items_total=items_total or total,
                    substage=substage,
                    force=force,
                )

            mapping = await _translate_targets(
                project, segments, targets, speakers, glossary, settings,
                report=report_batch_progress, done=done, total=total,
            )
        return batch_index, targets, mapping

    tasks = [
        asyncio.create_task(translate_targets(idx, targets)) for idx, targets in pending
    ]
    try:
        for task in asyncio.as_completed(tasks):
            batch_index, batch, mapping = await task
            for seg in batch:
                if seg["idx"] not in mapping:
                    # This representative stayed untranslatable and was
                    # already flagged missing_translation by
                    # _translate_targets; its duplicates share its fate and
                    # get the same flag so they are not silently left blank.
                    for dup in dup_map.get(seg["idx"], []):
                        add_flag(
                            dup["id"],
                            pid,
                            "missing_translation",
                            _missing_translation_reason(dup["idx"]),
                        )
                    continue
                text = mapping[seg["idx"]]
                if text != (seg.get("text_km_draft") or ""):
                    update_segment(seg["id"], text_km_draft=text)
                    seg["text_km_draft"] = text
                # Identical source lines share the representative's result.
                for dup in dup_map.get(seg["idx"], []):
                    if text != (dup.get("text_km_draft") or ""):
                        update_segment(dup["id"], text_km_draft=text)
                        dup["text_km_draft"] = text
            done += len(batch) + sum(
                len(dup_map.get(seg["idx"], [])) for seg in batch
            )
            # P1/P2: checkpoint AFTER the batch's translations are in the
            # DB, never before — a crash between the two would otherwise
            # mark untranslated lines as done.
            save_translate_batch(
                pid,
                batch_index,
                start_idx=batch[0]["idx"],
                end_idx=batch[-1]["idx"],
                segment_count=len(batch),
                source_hash=batch_hashes[batch_index],
                provider=provider_name,
                model=model_name,
                prompt_version=PROMPT_VERSION,
            )
            await report(
                8 + done / total * 92,
                items_done=done,
                items_total=total,
                substage="AI translation",
            )
    except BaseException:
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise
    # P5: translated counts are persisted before the stage reports done.
    try:
        refresh_project_counts(pid)
    except Exception:
        LOGGER.warning("Could not refresh project counts for %s", pid, exc_info=True)
    await report(100)
