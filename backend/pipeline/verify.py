"""Stage 7 - meaning verification, coverage and export gating."""
from __future__ import annotations

import asyncio
import re

import config
from db import (
    add_flag,
    clear_flags,
    clear_flags_by_kind,
    get_flags,
    get_glossary,
    get_segments,
    get_settings,
    update_project,
)
from pipeline.base import Reporter
from providers import llm

KHMER_RE = re.compile(r"[\u1780-\u17ff]")
FOREIGN_SCRIPT_RE = re.compile(r"[\u0e00-\u0eff\u0980-\u09ff\u1200-\u137f\u3400-\u9fff]")
NUMBER_RE = re.compile(r"\d+")
CHINESE_AMOUNT_RE = re.compile(r"(\d+)\s*([万萬亿億])(?:\s*(\d+))?")
KHMER_DIGIT_TRANSLATION = str.maketrans("០១២៣៤៥៦៧៨៩", "0123456789")
BATCH = config.LLM_BATCH_SIZE
TRANSLATION_FLAG_KINDS = {"missing_translation", "foreign_script", "meaning", "numbers", "glossary"}

SYSTEM = (
    "You verify movie subtitle translations. For each pair compare the Chinese "
    "source with the Khmer translation. Flag only real meaning errors (wrong "
    "fact, wrong speaker intent, missing negation, added information). Minor "
    "style differences are OK. Reply with strict JSON only: "
    "{\"segments\": {\"<id>\": {\"ok\": true|false, \"reason\": \"...\"}}}."
)


def valid_khmer(text: str | None) -> bool:
    value = (text or "").strip()
    return bool(KHMER_RE.search(value)) and not FOREIGN_SCRIPT_RE.search(value)


def translation_issue_count(flags: list[dict], segments: list[dict] | None = None) -> int:
    segment_ids = {
        flag.get("segment_id")
        for flag in flags
        if flag.get("kind") in TRANSLATION_FLAG_KINDS and flag.get("segment_id") is not None
    }
    for segment in segments or []:
        if not segment.get("non_dialogue") and not valid_khmer(segment.get("text_km_final")):
            segment_ids.add(segment.get("id"))
    segment_ids.discard(None)
    return len(segment_ids)


def coverage_of(segments: list[dict]) -> float:
    spoken = [s for s in segments if not s.get("non_dialogue")]
    if not spoken:
        return 0.0
    good = sum(1 for s in spoken if valid_khmer(s.get("text_km_final")))
    return round(good / len(spoken), 4)


def _basic_flags(seg: dict, glossary: list[dict]) -> list[tuple[str, str]]:
    flags: list[tuple[str, str]] = []
    source = (seg.get("text_zh") or "").strip()
    final = (seg.get("text_km_final") or "").strip()
    draft = (seg.get("text_km_draft") or "").strip()
    if not final or not KHMER_RE.search(final):
        flags.append(("missing_translation", "គ្មានអត្ថបទខ្មែរ"))
        return flags
    if FOREIGN_SCRIPT_RE.search(final):
        flags.append(("foreign_script", "អត្ថបទមានអក្សរភាសាផ្សេងលាយជាមួយខ្មែរ"))
    if draft and (len(final) < len(draft) * 0.35 or len(final) > len(draft) * 2.5):
        flags.append(("length", "ប្រវែងអត្ថបទខុសគ្នាខ្លាំង"))
    src_numbers = NUMBER_RE.findall(source)
    # Normalize Chinese large-number units into a numeric amount. For example,
    # 500万 and a Khmer subtitle saying ៥ លាន both mean 5,000,000.
    km_text = final.translate(KHMER_DIGIT_TRANSLATION)
    km_numbers = [int(value) for value in NUMBER_RE.findall(km_text)]
    km_digits = "".join(NUMBER_RE.findall(km_text))
    source_amounts = []
    for amount, unit, remainder in CHINESE_AMOUNT_RE.findall(source):
        multiplier = 100_000_000 if unit in {"亿", "億"} else 10_000
        source_amounts.append(int(amount) * multiplier + int(remainder or 0))
    number_mismatch = False
    if source_amounts:
        unit_match = None
        for unit_word, multiplier in (("លាន", 1_000_000), ("សែន", 100_000), ("ម៉ឺន", 10_000)):
            if unit_word in final:
                unit_match = multiplier
                break
        for amount in source_amounts:
            if unit_match and amount % unit_match == 0:
                expected = amount // unit_match
                if expected not in km_numbers:
                    number_mismatch = True
                    break
            elif str(amount) not in km_digits:
                number_mismatch = True
                break
    elif src_numbers:
        # Khmer numerals and spacing/group separators are formatting choices.
        number_mismatch = any(number not in km_digits for number in src_numbers)
    if number_mismatch:
        flags.append(("numbers", f"លេខមិនគ្រប់: {', '.join(sorted(set(src_numbers)))}"))
    for entry in glossary:
        source_term = (entry.get("term") or "").strip()
        # A draft can contain an incorrectly inferred name. Only enforce a glossary
        # entry when its source term is actually present in this segment; otherwise
        # the checker can repeatedly re-add a false warning after a valid refinement.
        if not source_term or source_term not in source:
            continue
        term = entry.get("translation") or ""
        # Glossary values can include a romanized hint in parentheses, while
        # the spoken Khmer uses the Khmer name alone. Require only the Khmer
        # portion; romanization is not expected in the final dubbing script.
        khmer_term = re.sub(r"\s*\([^)]*\)", "", term).strip()
        khmer_term = re.sub(r"^ក្រុមហ៊ុន\s+", "", khmer_term).strip()
        if khmer_term and khmer_term in (seg.get("text_km_draft") or "") and khmer_term not in final:
            flags.append(("glossary", f"ខកខានពាក្យ: {term}"))
    return flags


def refresh_basic_flags(project_id: str, segments: list[dict] | None = None) -> None:
    """Recompute deterministic checks so stale warnings follow current rules."""
    current_segments = segments if segments is not None else get_segments(project_id)
    clear_flags_by_kind(
        project_id,
        ["missing_translation", "foreign_script", "length", "numbers", "glossary"],
    )
    glossary = get_glossary(project_id)
    for seg in current_segments:
        if seg.get("non_dialogue"):
            continue
        for kind, reason in _basic_flags(seg, glossary):
            add_flag(seg["id"], project_id, kind, reason)


async def _llm_check(
    segments: list[dict],
    settings,
    project_id: str,
    report: Reporter,
) -> None:
    if not config.VERIFY_LLM or not llm.is_live(settings) or not segments:
        return
    total = len(segments)
    ranges = [(start, min(total, start + BATCH)) for start in range(0, total, BATCH)]
    concurrency = min(
        config.LLM_BATCH_CONCURRENCY,
        2 if (settings.get("llm_provider") or "").lower() == "ollama" else config.LLM_BATCH_CONCURRENCY,
    )
    semaphore = asyncio.Semaphore(concurrency)

    async def verify_range(start: int, end: int):
        batch = segments[start:end]
        lines = "\n".join(
            f'{s["idx"]}\nZH: {s.get("text_zh") or ""}\nKM: {s.get("text_km_final") or ""}'
            for s in batch
        )
        async with semaphore:
            reply = await llm.complete("Pairs:\n" + lines, SYSTEM, settings)
        data = llm.repair_json(reply or "")
        raw = data.get("segments") if isinstance(data, dict) else None
        return batch, raw if isinstance(raw, dict) else {}

    tasks = [asyncio.create_task(verify_range(start, end)) for start, end in ranges]
    completed = 0
    try:
        for task in asyncio.as_completed(tasks):
            batch, raw = await task
            by_idx = {s["idx"]: s for s in batch}
            for key, verdict in raw.items():
                try:
                    idx = int(key)
                except (TypeError, ValueError):
                    continue
                seg = by_idx.get(idx)
                if not seg or not isinstance(verdict, dict):
                    continue
                if verdict.get("ok") is False:
                    add_flag(seg["id"], project_id, "meaning", str(verdict.get("reason") or "អត្ថន័យមិនត្រូវ"))
            completed += len(batch)
            await report(35 + 50 * completed / total)
    except BaseException:
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise


async def run(project: dict, report: Reporter) -> None:
    pid = project["id"]
    segments = get_segments(pid)
    clear_flags(pid)
    await report(10)

    glossary = get_glossary(pid)
    for seg in segments:
        if seg.get("non_dialogue"):
            continue
        for kind, reason in _basic_flags(seg, glossary):
            add_flag(seg["id"], pid, kind, reason)
    await report(35)

    await _llm_check(
        [s for s in segments if not s.get("non_dialogue")],
        get_settings(),
        pid,
        report,
    )
    await report(85)

    coverage = coverage_of(segments)
    update_project(pid, coverage=coverage)
    spoken = [s for s in segments if not s.get("non_dialogue")]
    if spoken and coverage < 1.0 and config.REQUIRE_COVERAGE:
        missing = sum(
            1
            for s in spoken
            if not KHMER_RE.search((s.get("text_km_final") or "").strip())
            or FOREIGN_SCRIPT_RE.search((s.get("text_km_final") or "").strip())
        )
        if missing:
            raise RuntimeError(
                f"ការបកប្រែមិនពេញលេញ៖ នៅសល់ {missing}/{len(spoken)} ប្រយោគខ្វះអត្ថបទខ្មែរ ឬមានអក្សរភាសាផ្សេងលាយ។ "
                "សូមកែ ឬបកប្រែឡើងវិញមុននាំចេញ។"
            )
    flags = get_flags(pid)
    await report(100)
    print(f"[verify] project={pid} segments={len(segments)} coverage={coverage} flags={len(flags)}")
