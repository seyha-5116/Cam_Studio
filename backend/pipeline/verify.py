"""Stage 7 - meaning verification, coverage and export gating."""
from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any

import config
from db import (
    add_flag,
    add_flags_batch,
    add_flag_exemptions,
    add_version,
    clear_flag_exemptions,
    clear_flags_by_kind,
    clear_repair_review,
    clear_segment_flags_by_kind,
    get_flag_exemptions,
    get_flags,
    get_glossary,
    get_repair_review,
    get_segments,
    get_settings,
    record_repair_review,
    update_project,
    update_segment,
)
from pipeline.base import Reporter
from providers import llm

LOGGER = logging.getLogger(__name__)

KHMER_RE = re.compile(r"[\u1780-\u17ff]")
FOREIGN_SCRIPT_RE = re.compile(r"[\u0e00-\u0eff\u0980-\u09ff\u1200-\u137f\u3400-\u9fff]")
# Commas are thousand separators, not separate numbers: "1,000" is one
# amount (1000), not "1" and "000" — the old pattern flagged every
# comma-formatted number as a mismatch.
NUMBER_RE = re.compile(r"\d[\d,]*(?:\.\d+)?")
CHINESE_AMOUNT_RE = re.compile(r"(\d[\d,]*(?:\.\d+)?)\s*([万萬亿億])(?:\s*(\d[\d,]*(?:\.\d+)?))?")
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
    # "កន្លះ" is a half: "មួយកន្លះ" is 1.5, "ពីរកន្លះលាន" is 2,500,000.
    # Without it every "X.5" source amount was flagged as a number mismatch
    # even though the Khmer was correct.
    "កន្លះ": 0.5,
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
# How many times the auto-repair loop may ask the AI about the same project
# in one pipeline run. A line the AI cannot fix twice is declared
# "needs a human" instead of being asked forever.
AUTO_REPAIR_MAX_ATTEMPTS = 3
# After this many failed AI attempts on one line (same text), the line is
# declared "needs a human" with its reason and is never re-asked until a
# human edits the text.
REPAIR_FAIL_LIMIT = 2
TRANSLATION_FLAG_KINDS = {"missing_translation", "foreign_script", "meaning", "numbers", "glossary"}
# The deterministic flag kinds refresh_basic_flags() owns (and re-derives).
# run() clears ONLY these at the start of a verify pass, so flags written by
# other stages — tts_failed and too_long from the TTS stage, and LLM
# "meaning" verdicts — survive a re-run instead of being wiped by the old
# clear_flags(pid) call that deleted every flag for the project.
DETERMINISTIC_FLAG_KINDS = ["missing_translation", "foreign_script", "length", "numbers", "glossary"]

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
    src_numbers = [n.replace(",", "") for n in NUMBER_RE.findall(source)]
    # Normalize Chinese large-number units into numeric amounts. For example,
    # 500万 and a Khmer subtitle saying ៥ លាន both mean 5,000,000.
    km_text = final.translate(KHMER_DIGIT_TRANSLATION)
    km_amounts = _khmer_amounts(km_text)
    source_amounts = []
    for match in CHINESE_AMOUNT_RE.finditer(source):
        amount, unit, remainder = match.groups()
        # A lone comma before 万/億 (e.g. ',万' from STT) must not crash float().
        if not amount.replace(",", "").strip():
            continue
        multiplier = 100_000_000 if unit in {"亿", "億"} else 10_000
        total = float(amount.replace(",", "")) * multiplier
        if remainder:
            # The group after 亿 is a 万 group: 1亿5000万 is 150,000,000, not
            # 100,005,000. Scale it only when it is followed by 万/萬 (the
            # explicit unit); a trailing group after 万 itself is plain.
            following = source[match.end():match.end() + 1]
            if unit in {"亿", "億"} and following in {"万", "萬"}:
                total += float(remainder.replace(",", "")) * 10_000
            else:
                total += float(remainder.replace(",", ""))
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
    Exemptions recorded in the database (AI "pass" verdicts persisted by
    repair) are honoured too, so an export's own refresh cannot undo a pass
    the AI already gave. Exemptions are cleared when a line's text changes,
    so a fresh check always runs on new text.
    """
    current_segments = segments if segments is not None else get_segments(project_id)
    clear_flags_by_kind(
        project_id,
        ["missing_translation", "foreign_script", "length", "numbers", "glossary"],
    )
    prepared = _prepare_glossary(get_glossary(project_id))
    stored_exempt = get_flag_exemptions(project_id)
    pending_flags: list[tuple[int, str, str]] = []
    for seg in current_segments:
        if seg.get("non_dialogue"):
            continue
        skipped = (exempt or {}).get(seg["id"], set()) | stored_exempt.get(
            seg["id"], set()
        )
        for kind, reason in _basic_flags(seg, [], prepared):
            if kind in skipped:
                continue
            pending_flags.append((seg["id"], kind, reason))
    # One transaction for the whole refresh instead of one DB write per flag.
    add_flags_batch(project_id, pending_flags)


def _safe_int(value: Any) -> int:
    try:
        return int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return 0

REPAIR_SYSTEM = (
    "You are a careful Chinese-to-Khmer subtitle translation reviewer. For each line, "
    "compare the Chinese source with the Khmer and the nearby dialogue. Verifier notes "
    "can be false positives: if the Khmer preserves the source meaning, choose pass and "
    "return the original Khmer unchanged. Choose fix only for a concrete material error "
    "such as reversed meaning, omitted negation, wrong person/number, or missing key fact. "
    "Do not flag style, brevity, natural adaptation, or uncertain context. For fix, produce "
    "concise natural spoken Khmer, preserve names/numbers, and add no facts. If uncertain, "
    "choose review and explain briefly in reason why a human should look. Return strict JSON only: "
    "{\"segments\": {\"idx\": {\"action\":\"pass|fix|review\",\"text\":\"Khmer line\",\"reason\":\"...\"}}}."
)


def _needs_human_list(
    project_id: str, segments: list[dict] | None = None
) -> list[dict[str, Any]]:
    """Lines already declared "needs a human", with kinds and reasons.

    These are the lines no auto-fix will touch again until a human edits
    their text — the Review queue, not a silent retry loop.
    """
    current = segments if segments is not None else get_segments(project_id)
    by_id = {seg["id"]: seg for seg in current}
    memory = get_repair_review(project_id)
    flags = get_flags(project_id)
    kinds_by_segment: dict[int, list[str]] = {}
    for flag in flags:
        if flag.get("kind") in TRANSLATION_FLAG_KINDS and flag.get("segment_id") in by_id:
            kinds_by_segment.setdefault(int(flag["segment_id"]), []).append(
                str(flag.get("kind"))
            )
    out: list[dict[str, Any]] = []
    for seg_id, state in memory.items():
        if not state.get("needs_human") or seg_id not in by_id:
            continue
        seg = by_id[seg_id]
        reason = state.get("last_reason") or ", ".join(
            sorted(set(kinds_by_segment.get(seg_id, [])))
        )
        out.append(
            {
                "idx": _safe_int(seg.get("idx")),
                "segment_id": seg_id,
                "kinds": sorted(set(kinds_by_segment.get(seg_id, []))),
                "reason": reason or "ត្រូវការអ្នកពិនិត្យដោយដៃ",
            }
        )
    return sorted(out, key=lambda item: item["idx"])


async def review_flagged_segments(
    project_id: str,
    settings: dict,
    *,
    segments: list[dict] | None = None,
    only_segment_ids: list[int] | set[int] | None = None,
    on_progress=None,
) -> dict[str, Any]:
    """One AI review pass over the currently flagged translation lines.

    v3.0 resilience contract (the old version collected every decision
    first and applied them only after ALL batches, so one bad AI reply
    in batch 30 of 49 raised ValueError, aborted the whole repair and
    saved NOTHING -- the user saw a bare 500 and 386 lines stayed
    flagged forever):

    * Batches of 8 are applied and saved one batch at a time, so
      progress already made survives any later failure (including the
      HTTP request timing out in the frontend proxy).
    * A batch whose reply is unusable (invalid JSON / provider error)
      is retried once, then skipped and reported in ``failed_batches``
      with its segment ids and line numbers. It never aborts the rest.
    * Three consecutive provider failures trip a circuit breaker: the
      remaining batches are reported as failed without burning more
      calls against a dead provider.
    * ``only_segment_ids`` re-reviews exactly those lines (the
      retry-failed-only path); it also bypasses the needs-human skip,
      because the user explicitly asked for those lines again.
    * Lines already declared "needs a human" are otherwise skipped --
      the AI is never re-asked about them until a human edits the text.
    * This function no longer raises for a bad batch reply or a
      provider error; the structured result says what was fixed, what
      remains, which batches failed and which lines need a human.
    """
    current = segments if segments is not None else get_segments(project_id)
    spoken = [s for s in current if not s.get("non_dialogue")]
    # Refresh first: target selection must use current flags, not stale ones.
    refresh_basic_flags(project_id, spoken)
    flags = get_flags(project_id)
    flagged_ids = {
        flag.get("segment_id")
        for flag in flags
        if flag.get("kind") in TRANSLATION_FLAG_KINDS
    }
    by_id = {segment["id"]: position for position, segment in enumerate(spoken)}
    targets = [spoken[by_id[sid]] for sid in flagged_ids if sid in by_id]
    if only_segment_ids is not None:
        wanted = {int(sid) for sid in only_segment_ids}
        targets = [seg for seg in targets if seg["id"] in wanted]
    locked = [seg for seg in targets if seg.get("locked")]
    targets = [seg for seg in targets if not seg.get("locked")]

    memory = get_repair_review(project_id)
    if only_segment_ids is not None:
        skipped_ids: set[int] = set()
    else:
        skipped_ids = {
            seg["id"] for seg in targets if memory.get(seg["id"], {}).get("needs_human")
        }
    reviewable = [seg for seg in targets if seg["id"] not in skipped_ids]

    def _remaining_now() -> int:
        return translation_issue_count(get_flags(project_id), spoken)

    def _result(**overrides: Any) -> dict[str, Any]:
        needs_human = _needs_human_list(project_id)
        base: dict[str, Any] = {
            "ok": True,
            "reviewed": 0,
            "changed": 0,
            "failed": 0,
            "locked": len(locked),
            "remaining": _remaining_now(),
            "coverage": coverage_of(spoken),
            "passed": [],
            "passed_ids": [],
            "changed_ids": [],
            "fixed": [],
            "fixed_line_numbers": [],
            "needs_human": needs_human,
            "needs_human_line_numbers": [
                int(item["idx"]) + 1 for item in needs_human
            ],
            "skipped": len(skipped_ids),
            "failed_batches": [],
            "failed_segment_ids": [],
            "error_km": None,
        }
        base.update(overrides)
        return base

    if not reviewable:
        return _result()

    changed_ids: set[int] = set()
    reviewed_ids: set[int] = set()
    passed_ids: set[int] = set()
    failed_ids: set[int] = set()
    failed_batches: list[dict[str, Any]] = []
    batch_size = 8
    ordered = sorted(reviewable, key=lambda item: _safe_int(item.get("idx")))
    batches = [
        ordered[offset : offset + batch_size]
        for offset in range(0, len(ordered), batch_size)
    ]
    consecutive_provider_failures = 0

    def _flag_reasons(segment: dict) -> str:
        return "; ".join(
            str(flag.get("reason") or flag.get("kind"))
            for flag in flags
            if flag.get("segment_id") == segment["id"]
            and flag.get("kind") in TRANSLATION_FLAG_KINDS
        ) or "ប្រយោគនេះមានសញ្ញាបញ្ហាបកប្រែ"

    def _apply_batch(batch: list[dict], decisions: dict[int, dict]) -> None:
        """Apply + persist one batch's verdicts immediately."""
        for segment in batch:
            verdict = decisions.get(segment["id"])
            prev = memory.get(segment["id"], {})
            attempts = int(prev.get("attempts") or 0) + 1
            flag_reasons = _flag_reasons(segment)
            if not verdict:
                _record_failed_attempt(
                    project_id, segment["id"], attempts, "no_verdict",
                    "AI មិនបានផ្តល់ការសម្រេចសម្រាប់ប្រយោគនេះ",
                )
                failed_ids.add(segment["id"])
                continue
            action = str(verdict.get("action") or "review").lower()
            original = str(segment.get("text_km_final") or "").strip()
            candidate = str(verdict.get("text") or "").strip()
            verdict_reason = str(verdict.get("reason") or "").strip() or flag_reasons
            if action == "pass" and valid_khmer(original):
                clear_segment_flags_by_kind(segment["id"], TRANSLATION_FLAG_KINDS)
                reviewed_ids.add(segment["id"])
                passed_ids.add(segment["id"])
                record_repair_review(
                    project_id, segment["id"],
                    attempts=attempts, verdict="pass", reason=verdict_reason,
                )
            elif action == "fix":
                cleaned = FOREIGN_SCRIPT_RE.sub("", candidate).strip()
                accepted = candidate if valid_khmer(candidate) else (cleaned if valid_khmer(cleaned) else "")
                if not accepted:
                    _record_failed_attempt(
                        project_id, segment["id"], attempts, "fix_failed",
                        f"AI មិនអាចកែប្រយោគនេះបាន៖ {flag_reasons}",
                    )
                    failed_ids.add(segment["id"])
                    continue
                clear_segment_flags_by_kind(segment["id"], TRANSLATION_FLAG_KINDS)
                reviewed_ids.add(segment["id"])
                if accepted != original:
                    add_version(segment["id"], "ai_repair", original)
                    update_segment(
                        segment["id"],
                        text_km_final=accepted,
                        refined=1,
                        tts_path=None,
                        tts_duration=None,
                        tts_status="pending",
                    )
                    segment["text_km_final"] = accepted
                    segment["tts_path"] = None
                    segment["tts_duration"] = None
                    segment["tts_status"] = "pending"
                    changed_ids.add(segment["id"])
                else:
                    _record_failed_attempt(
                        project_id, segment["id"], attempts, "fix_no_change",
                        f"AI បានពិនិត្យហើយតែមិនបានកែអ្វីទេ៖ {flag_reasons}",
                    )
                    failed_ids.add(segment["id"])
                    continue
                record_repair_review(
                    project_id, segment["id"],
                    attempts=attempts, verdict="fix", reason=verdict_reason,
                )
            else:
                _record_failed_attempt(
                    project_id, segment["id"], attempts, "review", verdict_reason,
                )
                failed_ids.add(segment["id"])

    for batch_index, batch in enumerate(batches):
        line_numbers = [_safe_int(seg.get("idx")) + 1 for seg in batch]
        if consecutive_provider_failures >= 3:
            failed_batches.append({
                "batch_index": batch_index,
                "segment_ids": [seg["id"] for seg in batch],
                "line_numbers": line_numbers,
                "error_kind": "provider_unreachable",
                "message_km": "AI provider មិនឆ្លើយតប — បានរំលងក្រុមនេះ។ សូមពិនិត្យ Settings រួចចុចព្យាយាមក្រុមដែលបរាជ័យម្ដងទៀត។",
            })
            failed_ids.update(seg["id"] for seg in batch)
            continue
        lines = []
        for segment in batch:
            position = by_id[segment["id"]]
            before = spoken[max(0, position - 1)] if position else None
            after = spoken[position + 1] if position + 1 < len(spoken) else None
            record = {
                "idx": segment.get("idx"),
                "source_zh": segment.get("text_zh") or "",
                "current_khmer": segment.get("text_km_final") or "",
                "flag_notes": [
                    str(flag.get("reason") or flag.get("kind"))
                    for flag in flags
                    if flag.get("segment_id") == segment["id"]
                    and flag.get("kind") in TRANSLATION_FLAG_KINDS
                ],
                "previous": (before or {}).get("text_km_final") or "",
                "following": (after or {}).get("text_km_final") or "",
            }
            lines.append(json.dumps(record, ensure_ascii=False))
        prompt = (
            "Review these flagged subtitle lines. Return one decision per idx:\n"
            + "\n".join(lines)
        )
        decisions: dict[int, dict] | None = None
        last_error_kind = "invalid_response"
        last_error_km = "AI បានឆ្លើយតបមិនត្រឹមត្រូវសម្រាប់ក្រុមនេះ។"
        for _attempt in range(2):  # one retry, then skip-and-continue
            try:
                reply = await llm.complete(
                    prompt,
                    REPAIR_SYSTEM,
                    {**settings, "llm_retries": 1},
                    retries=1,
                )
            except Exception as exc:  # provider error: never abort the repair
                last_error_kind = "provider_error"
                last_error_km = (
                    "ការតភ្ជាប់ AI បរាជ័យសម្រាប់ក្រុមនេះ។ "
                    "សូមពិនិត្យ Settings → Test connection រួចព្យាយាមក្រុមដែលបរាជ័យម្ដងទៀត។"
                )
                LOGGER.warning(
                    "Repair batch %d/%d provider failure for %s (%s)",
                    batch_index + 1, len(batches), project_id, type(exc).__name__,
                )
                continue
            parsed = llm.repair_json(reply or "")
            raw = parsed.get("segments") if isinstance(parsed, dict) else None
            if not isinstance(raw, dict):
                last_error_kind = "invalid_response"
                last_error_km = "AI បានឆ្លើយតបមិនត្រឹមត្រូវសម្រាប់ក្រុមនេះ (មិនមែន JSON ដែលរំពឹង)។"
                LOGGER.warning(
                    "Repair batch %d/%d invalid AI reply for %s",
                    batch_index + 1, len(batches), project_id,
                )
                continue
            decisions = {}
            for segment in batch:
                verdict = raw.get(str(segment.get("idx")))
                if isinstance(verdict, dict):
                    decisions[segment["id"]] = verdict
            break
        if decisions is None:
            if last_error_kind == "provider_error":
                consecutive_provider_failures += 1
            failed_batches.append({
                "batch_index": batch_index,
                "segment_ids": [seg["id"] for seg in batch],
                "line_numbers": line_numbers,
                "error_kind": last_error_kind,
                "message_km": last_error_km,
            })
            failed_ids.update(seg["id"] for seg in batch)
        else:
            consecutive_provider_failures = 0
            _apply_batch(batch, decisions)
        if on_progress is not None:
            try:
                on_progress({
                    "batch_index": batch_index,
                    "batches_total": len(batches),
                    "reviewed": len(reviewed_ids),
                    "changed": len(changed_ids),
                    "failed_batches": len(failed_batches),
                })
            except Exception:
                LOGGER.debug("Repair progress callback failed", exc_info=True)

    if passed_ids:
        add_flag_exemptions(project_id, passed_ids, {"numbers", "glossary"})
    for segment_id in changed_ids:
        clear_flag_exemptions(segment_id=segment_id)
    refresh_basic_flags(
        project_id,
        spoken,
        exempt={segment_id: {"numbers", "glossary"} for segment_id in passed_ids},
    )
    fixed_sorted = sorted(
        changed_ids, key=lambda sid: _safe_int(spoken[by_id[sid]].get("idx"))
    )
    error_km = None
    if failed_batches and not reviewed_ids:
        error_km = failed_batches[0]["message_km"]
    return _result(
        ok=bool(reviewed_ids) or not failed_batches,
        reviewed=len(reviewed_ids),
        changed=len(changed_ids),
        failed=len(failed_ids),
        passed=sorted(_safe_int(spoken[by_id[sid]].get("idx")) for sid in passed_ids),
        passed_ids=sorted(passed_ids),
        changed_ids=sorted(changed_ids),
        fixed=[
            {"idx": _safe_int(spoken[by_id[sid]].get("idx")),
             "line": _safe_int(spoken[by_id[sid]].get("idx")) + 1}
            for sid in fixed_sorted
        ],
        fixed_line_numbers=[
            _safe_int(spoken[by_id[sid]].get("idx")) + 1 for sid in fixed_sorted
        ],
        failed_batches=failed_batches,
        failed_segment_ids=sorted(
            {sid for batch in failed_batches for sid in batch["segment_ids"]}
        ),
        error_km=error_km,
    )

def _record_failed_attempt(
    project_id: str,
    segment_id: int,
    attempts: int,
    verdict: str,
    reason: str,
) -> None:
    """Count a failed AI attempt; declare needs-human at the limit.

    A line the AI cannot fix twice is not asked a third time — it waits
    in the Review queue with its exact reason until a human edits it.
    """
    record_repair_review(
        project_id,
        segment_id,
        attempts=attempts,
        verdict=verdict,
        reason=reason,
        needs_human=attempts >= REPAIR_FAIL_LIMIT,
    )

async def auto_repair_loop(
    project: dict,
    report: Reporter,
    settings: dict,
    *,
    max_attempts: int = AUTO_REPAIR_MAX_ATTEMPTS,
) -> dict[str, Any]:
    """Repair flagged lines inside the pipeline, then re-verify.

    Runs at the end of the verify stage. Each attempt reviews the
    currently flagged lines with the AI and re-runs the deterministic
    checks on them. Lines the AI cannot fix are declared "needs a human"
    (with reasons) and left in the Review queue — the loop never blocks
    the pipeline: after max_attempts the job still completes 11/11 stages.
    """
    pid = project["id"]
    summary: dict[str, Any] = {
        "attempts": 0,
        "fixed": 0,
        "passed": 0,
        "remaining": 0,
        "needs_human": [],
        "skipped_no_llm": False,
        "error": None,
    }
    if not llm.is_live(settings):
        LOGGER.info("auto-repair skipped for project %s: no live LLM", pid)
        summary["skipped_no_llm"] = True
        segments = get_segments(pid)
        refresh_basic_flags(pid, segments)
        summary["remaining"] = translation_issue_count(get_flags(pid), segments)
        summary["needs_human"] = _needs_human_list(pid, segments)
        return summary
    for attempt in range(1, max_attempts + 1):
        segments = get_segments(pid)
        refresh_basic_flags(pid, segments)
        remaining = translation_issue_count(get_flags(pid), segments)
        summary["remaining"] = remaining
        if remaining == 0:
            break
        summary["attempts"] = attempt
        await report(
            86 + 10 * attempt / max_attempts,
            items_done=attempt,
            items_total=max_attempts,
            substage=f"Auto-repair {attempt}/{max_attempts}",
        )
        try:
            result = await review_flagged_segments(pid, settings)
        except Exception as exc:
            LOGGER.warning(
                "auto-repair attempt %d failed for project %s: %s", attempt, pid, exc
            )
            summary["error"] = str(exc)
            break
        summary["fixed"] += int(result.get("changed") or 0)
        summary["passed"] += len(result.get("passed") or [])
        summary["needs_human"] = result.get("needs_human") or []
        summary["remaining"] = int(result.get("remaining") or 0)
        # Re-verify the new text and store the fresh coverage.
        segments = get_segments(pid)
        refresh_basic_flags(pid, segments)
        coverage = coverage_of(segments)
        update_project(pid, coverage=coverage)
        summary["remaining"] = translation_issue_count(get_flags(pid), segments)
        if summary["remaining"] == 0:
            break
        if not result.get("reviewed") and not result.get("changed") and not result.get("failed"):
            # Nothing moved: every remaining line is already declared
            # needs-human, so another attempt would ask nothing new.
            break
    return summary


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


async def run(project: dict, report: Reporter, *, auto_repair: bool = True) -> None:
    pid = project["id"]
    segments = get_segments(pid)
    # Clear ONLY the deterministic translation flag kinds refresh_basic_flags
    # owns (DETERMINISTIC_FLAG_KINDS), per segment via
    # clear_segment_flags_by_kind. The old clear_flags(pid) deleted every
    # flag for the project, including tts_failed / too_long written by the
    # TTS stage and LLM "meaning" verdicts — a verify re-run then silently
    # lost the voice-failure record. Non-dialogue segments are re-checked
    # by the deterministic pass below only as spoken lines, so their flags
    # are untouched here too.
    for seg in segments:
        clear_segment_flags_by_kind(seg["id"], DETERMINISTIC_FLAG_KINDS)
    await report(10)

    prepared = _prepare_glossary(get_glossary(pid))
    spoken = [s for s in segments if not s.get("non_dialogue")]
    total = len(spoken)
    flagged_ids: set[int] = set()
    pending_flags: list[tuple[int, str, str]] = []
    # AI "pass" verdicts are stored exemptions: a full pipeline re-run must
    # not re-flag a line the AI already reviewed and passed, or repaired
    # lines come back on every run.
    stored_exempt = get_flag_exemptions(pid)
    checked = 0
    for seg in spoken:
        skipped = stored_exempt.get(seg["id"], set())
        for kind, reason in _basic_flags(seg, [], prepared):
            if kind in skipped:
                continue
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

    settings = get_settings()
    await _llm_check(
        spoken,
        settings,
        pid,
        report,
        skip_ids=flagged_ids,
    )
    await report(85)

    repair_summary = None
    if auto_repair:
        # Self-healing: fix what the AI can fix, then re-verify — inside
        # the pipeline, so the user no longer has to repair the same lines
        # by hand after every run.
        repair_summary = await auto_repair_loop(project, report, settings)
        await report(98)

    segments = get_segments(pid)
    coverage = coverage_of(segments)
    update_project(pid, coverage=coverage)
    spoken = [s for s in segments if not s.get("non_dialogue")]
    if spoken and coverage < 1.0:
        # Lines still missing valid Khmer are flagged for the Review queue.
        # They no longer fail the whole pipeline: the job must reach 11/11
        # stages, and the export gate still protects the export itself.
        missing = sum(
            1
            for s in spoken
            if not KHMER_RE.search((s.get("text_km_final") or "").strip())
            or FOREIGN_SCRIPT_RE.search((s.get("text_km_final") or "").strip())
        )
        if missing:
            LOGGER.warning(
                "verify: %d/%d lines still lack valid Khmer; flagged for review, pipeline continues",
                missing,
                len(spoken),
            )
    flags = get_flags(pid)
    await report(100)
    print(f"[verify] project={pid} segments={len(segments)} coverage={coverage} flags={len(flags)} repair={repair_summary}")
