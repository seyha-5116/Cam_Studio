"""Stage 7 - meaning verification, coverage and export gating."""
from __future__ import annotations

import asyncio
import re

import config
from db import (
    add_flag,
    add_flags_batch,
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
NUMBER_RE = re.compile(r"\d+(?:\.\d+)?")
CHINESE_AMOUNT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*([万萬亿億])(?:\s*(\d+(?:\.\d+)?))?")
KHMER_DIGIT_TRANSLATION = str.maketrans("០១២៣៤៥៦៧៨៩", "0123456789")
# Khmer number words (longest first when matching) and large-number units.
# "5.5លាន" and "ប្រាំលានកន្លះ" both mean 5,500,000; a bare "ប្រាំ" means 5.
KHMER_NUMBER_WORDS: dict[str, float] = {
    "មួយលាន": 1_000_000,
    "មួយសែន": 100_000,
    "មួយម៉ឺន": 10_000,
    "មួយពាន់": 1_000,
    "មួយរយ": 100,
    "ប្រាំបួន": 9,
    "ប្រាំបី": 8,
    "ប្រាំពីរ": 7,
    "ប្រាំមួយ": 6,
    "សាមសិប": 30,
    "សែសិប": 40,
    "ហាសិប": 50,
    "ហុកសិប": 60,
    "ចិតសិប": 70,
    "ប៉ែតសិប": 80,
    "កៅសិប": 90,
    "ប្រាំ": 5,
    "បួន": 4,
    "មួយ": 1,
    "ពីរ": 2,
    "បី": 3,
    "ដប់": 10,
    "ម្ភៃ": 20,
}
KHMER_UNIT_WORDS: dict[str, float] = {
    "លាន": 1_000_000,
    "សែន": 100_000,
    "ម៉ឺន": 10_000,
    "ពាន់": 1_000,
    "រយ": 100,
}
_NUMBER_WORD_ALTERNATION = "|".join(
    sorted(KHMER_NUMBER_WORDS, key=len, reverse=True)
)
# Pre-compiled once at module load (not per segment / per call): the
# deterministic checks run over every segment, so recompiling these patterns
# inside the hot loop was pure overhead.
_KHMER_NUMBER_WORD_RE = re.compile(_NUMBER_WORD_ALTERNATION)
_KHMER_NUMBER_PHRASE_RE = re.compile(
    rf"((?:{_NUMBER_WORD_ALTERNATION})(?:\s*(?:{_NUMBER_WORD_ALTERNATION}))*)\s*"
    rf"({'|'.join(sorted(KHMER_UNIT_WORDS, key=len, reverse=True))})?"
)
_KHMER_DIGIT_AMOUNT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(លាន|សែន|ម៉ឺន|ពាន់|រយ)?")
_PAREN_HINT_RE = re.compile(r"\s*\([^)]*\)")
_COMPANY_PREFIX_RE = re.compile(r"^ក្រុមហ៊ុន\s+")


def _parse_khmer_number_phrase(phrase: str) -> float:
    """Parse an additive Khmer number phrase (e.g. ដប់ប្រាំ=15, ពីររយ=200)."""
    words = _KHMER_NUMBER_WORD_RE.findall(phrase)
    value = 0.0
    current = 0.0
    for word in words:
        amount = KHMER_NUMBER_WORDS[word]
        if amount in KHMER_UNIT_WORDS.values() and amount >= 100 and word in {
            "មួយរយ",
            "មួយពាន់",
            "មួយម៉ឺន",
            "មួយសែន",
            "មួយលាន",
        }:
            # "មួយរយ" etc. are already complete values, not multipliers.
            value += amount
            continue
        if amount >= 100:
            current = (current or 1.0) * amount
            value += current
            current = 0.0
        else:
            current += amount
    return value + current


def _khmer_amounts(text: str) -> set[float]:
    """All numeric amounts a Khmer line expresses, as floats.

    Covers Arabic/Khmer digits (5.5លាន -> 5,500,000), digit+unit pairs, and
    Khmer number words (ប្រាំលាន -> 5,000,000, ដប់ប្រាំ -> 15).
    """
    amounts: set[float] = set()
    for match in _KHMER_DIGIT_AMOUNT_RE.finditer(text):
        number = float(match.group(1))
        unit = match.group(2)
        amounts.add(number * KHMER_UNIT_WORDS[unit] if unit else number)
    for match in _KHMER_NUMBER_PHRASE_RE.finditer(text):
        phrase, unit = match.group(1), match.group(2)
        value = _parse_khmer_number_phrase(phrase)
        if unit:
            value *= KHMER_UNIT_WORDS[unit]
        if value:
            amounts.add(value)
    return amounts


def _amounts_match(expected: float, amounts: set[float]) -> bool:
    """Float-tolerant membership: 5.5លាន must match a 5,500,000 source amount."""
    if not amounts:
        return False
    tolerance = max(1.0, abs(expected) * 0.001)
    return any(abs(amount - expected) <= tolerance for amount in amounts)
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


def _prepare_glossary(glossary: list[dict]) -> list[tuple[str, str]]:
    """Normalise glossary entries once per run instead of per segment.

    Returns (source_term, khmer_term) pairs that actually need enforcing.
    """
    prepared: list[tuple[str, str]] = []
    for entry in glossary:
        source_term = (entry.get("term") or "").strip()
        if not source_term:
            continue
        term = entry.get("translation") or ""
        # Glossary values can include a romanized hint in parentheses, while
        # the spoken Khmer uses the Khmer name alone. Require only the Khmer
        # portion; romanization is not expected in the final dubbing script.
        khmer_term = _PAREN_HINT_RE.sub("", term).strip()
        khmer_term = _COMPANY_PREFIX_RE.sub("", khmer_term).strip()
        if khmer_term:
            prepared.append((source_term, khmer_term))
    return prepared


def _basic_flags(
    seg: dict,
    glossary: list[dict],
    prepared_glossary: list[tuple[str, str]] | None = None,
) -> list[tuple[str, str]]:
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
    # Normalize Chinese large-number units into numeric amounts. For example,
    # 500万 and a Khmer subtitle saying ៥ លាន both mean 5,000,000.
    km_text = final.translate(KHMER_DIGIT_TRANSLATION)
    km_amounts = _khmer_amounts(km_text)
    source_amounts = []
    for match in CHINESE_AMOUNT_RE.finditer(source):
        amount, unit, remainder = match.groups()
        multiplier = 100_000_000 if unit in {"亿", "億"} else 10_000
        total = float(amount) * multiplier
        if remainder:
            # The group after 亿 is a 万 group: 1亿5000万 is 150,000,000, not
            # 100,005,000. Scale it only when it is followed by 万/萬 (the
            # explicit unit); a trailing group after 万 itself is plain.
            following = source[match.end():match.end() + 1]
            if unit in {"亿", "億"} and following in {"万", "萬"}:
                total += float(remainder) * 10_000
            else:
                total += float(remainder)
        source_amounts.append(total)
    number_mismatch = False
    if source_amounts:
        # Compare tokenised amounts with float tolerance, not substrings of
        # concatenated digits: "5.5លាន" (5,500,000) and "ប្រាំលាន" must match
        # their source amounts, and "5" must not match inside "5000000".
        for amount in source_amounts:
            if not _amounts_match(amount, km_amounts):
                number_mismatch = True
                break
    elif src_numbers:
        # Khmer numerals and spacing/group separators are formatting choices.
        number_mismatch = any(
            not _amounts_match(float(number), km_amounts) for number in src_numbers
        )
    if number_mismatch:
        flags.append(("numbers", f"លេខមិនគ្រប់: {', '.join(sorted(set(src_numbers)))}"))
    for source_term, khmer_term in prepared_glossary if prepared_glossary is not None else _prepare_glossary(glossary):
        # A draft can contain an incorrectly inferred name. Only enforce a glossary
        # entry when its source term is actually present in this segment; otherwise
        # the checker can repeatedly re-add a false warning after a valid refinement.
        if source_term not in source:
            continue
        # Enforce against the final text only. The draft is an earlier,
        # possibly wrong inference, so requiring the term there let a correct
        # final line (term fixed by refinement) keep a stale glossary flag.
        if khmer_term not in final:
            flags.append(("glossary", f"ខកខានពាក្យ: {khmer_term}"))
    return flags


def refresh_basic_flags(
    project_id: str,
    segments: list[dict] | None = None,
    exempt: dict[int, set[str]] | None = None,
) -> None:
    """Recompute deterministic checks so stale warnings follow current rules.

    ``exempt`` maps segment id -> flag kinds the caller has already reviewed
    and accepted (e.g. an LLM "pass" in repair): those kinds are not re-added
    for those segments, so a reviewed pass cannot be undone by this refresh.
    """
    current_segments = segments if segments is not None else get_segments(project_id)
    clear_flags_by_kind(
        project_id,
        ["missing_translation", "foreign_script", "length", "numbers", "glossary"],
    )
    prepared = _prepare_glossary(get_glossary(project_id))
    pending_flags: list[tuple[int, str, str]] = []
    for seg in current_segments:
        if seg.get("non_dialogue"):
            continue
        skipped = (exempt or {}).get(seg["id"], set())
        for kind, reason in _basic_flags(seg, [], prepared):
            if kind in skipped:
                continue
            pending_flags.append((seg["id"], kind, reason))
    # One transaction for the whole refresh instead of one DB write per flag.
    add_flags_batch(project_id, pending_flags)


async def _llm_check(
    segments: list[dict],
    settings,
    project_id: str,
    report: Reporter,
    skip_ids: set[int] | None = None,
) -> None:
    """LLM meaning verdicts, only for segments that actually need one.

    Segments already flagged by a deterministic check are queued for review
    anyway, so an LLM verdict there adds cost without changing the outcome.
    Skipped when VERIFY_LLM is off or no live LLM is configured.
    """
    if not config.VERIFY_LLM or not llm.is_live(settings) or not segments:
        return
    segments = [s for s in segments if s.get("id") not in (skip_ids or set())]
    if not segments:
        return
    total = len(segments)
    ranges = [(start, min(total, start + BATCH)) for start in range(0, total, BATCH)]
    concurrency = min(
        config.LLM_CONCURRENCY,
        2 if (settings.get("llm_provider") or "").lower() == "ollama" else config.LLM_CONCURRENCY,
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
            await report(
                35 + 50 * completed / total,
                items_done=completed,
                items_total=total,
                substage="LLM meaning check",
            )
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

    prepared = _prepare_glossary(get_glossary(pid))
    spoken = [s for s in segments if not s.get("non_dialogue")]
    total = len(spoken)
    flagged_ids: set[int] = set()
    pending_flags: list[tuple[int, str, str]] = []
    checked = 0
    for seg in spoken:
        for kind, reason in _basic_flags(seg, [], prepared):
            pending_flags.append((seg["id"], kind, reason))
            flagged_ids.add(seg["id"])
        checked += 1
        # Report per chunk, not only at the end of the deterministic pass.
        if checked % 200 == 0 or checked == total:
            add_flags_batch(pid, pending_flags)
            pending_flags = []
            await report(
                10 + 25 * checked / total if total else 35,
                items_done=checked,
                items_total=total,
                substage="deterministic checks",
            )
    if pending_flags:
        add_flags_batch(pid, pending_flags)
    await report(35, items_done=total, items_total=total, substage="deterministic checks")

    await _llm_check(
        spoken,
        get_settings(),
        pid,
        report,
        skip_ids=flagged_ids,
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
