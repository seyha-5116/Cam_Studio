"""Phase 1 — Copyright Risk Check (deterministic, offline, honest).

``assess_copyright_risk`` looks only at facts the project already stores
(source type / URL / uploader / duration / rights confirmation) and at the
chosen export options. It calls no external API, no network and no LLM,
so its result is the same every time for the same inputs.

It NEVER claims certainty: dubbing a video into Khmer does not remove the
original owner's copyright on the footage or the original audio, and no
local check can guarantee a platform will not strike the upload. The
fixed Khmer disclaimer below is part of every assessment.
"""
from __future__ import annotations

import json
from typing import Any
from urllib.parse import urlparse

DISCLAIMER_KM = (
    "ការពិនិត្យនេះមិនអាចធានាថាមិនជាប់រក្សាសិទ្ធិទេ។ "
    "ការឌូបសំឡេងខ្មែរមិនបានលុបសិទ្ធិរបស់អ្នកជាម្ចាស់ដើមលើវីដេអូ "
    "និងសំឡេងដើមឡើយ។ អ្នកជាអ្នកទទួលខុសត្រូវលើការផុសវីដេអូនេះ។"
)

# Domains where full dramas / licensed shows are commonly hosted. A URL
# from one of these is treated as third-party licensed content unless the
# uploader is the rights holder's own channel — which this local check
# cannot verify, so it stays a warning, never a pass.
DRAMA_DOMAINS = frozenset(
    {
        "youtube.com",
        "youtu.be",
        "iqiyi.com",
        "youku.com",
        "v.qq.com",
        "wetv.vip",
        "netflix.com",
        "viu.com",
        "dailymotion.com",
        "bilibili.com",
        "mgtv.com",
        "tiktok.com",
        "facebook.com",
        "fb.watch",
    }
)

LONG_VIDEO_SECONDS = 20 * 60  # >= 20 នាទី = វីដេអូពេញ / ភាគពេញ
SHORT_CLIP_SECONDS = 3 * 60  # < 3 នាទី = ខ្លី


def _as_dict(value: Any) -> dict[str, Any]:
    """source_meta may arrive as a dict (db layer) or a JSON string."""
    if isinstance(value, dict):
        return value
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except (ValueError, TypeError):
            return {}
        return parsed if isinstance(parsed, dict) else {}
    return {}


def _domain_of(url: str | None) -> str:
    if not url:
        return ""
    try:
        host = urlparse(url).netloc.lower()
    except Exception:
        return ""
    if host.startswith("www."):
        host = host[4:]
    return host


def _is_drama_domain(host: str) -> bool:
    return any(host == d or host.endswith("." + d) for d in DRAMA_DOMAINS)


def assess_copyright_risk(
    project: dict[str, Any], export_options: dict[str, Any] | None = None
) -> dict[str, Any]:
    """Assess copyright risk for one project.

    ``project`` is a row as returned by ``db.get_project`` (source_type,
    source_url, duration in seconds, rights_confirmed 0/1, source_meta).
    ``export_options`` is the ExportBody dict from the export page
    (include_source, original_volume, format) or None.
    """
    options = export_options or {}
    source_type = str(project.get("source_type") or "")
    meta = _as_dict(project.get("source_meta"))
    url = str(project.get("source_url") or meta.get("webpage_url") or "")
    host = _domain_of(url)
    uploader = str(meta.get("uploader") or "").strip()
    duration = project.get("duration") or 0
    try:
        duration = float(duration)
    except (TypeError, ValueError):
        duration = 0.0
    source_duration = meta.get("duration")
    try:
        source_duration = float(source_duration) if source_duration else None
    except (TypeError, ValueError):
        source_duration = None
    rights_confirmed = bool(project.get("rights_confirmed"))
    is_demo = source_type == "demo"

    score = 0
    checks: list[dict[str, str]] = []
    reasons_km: list[str] = []

    # (a) Rights confirmation — the strongest single signal. A demo project
    # uses the app's own sample footage, so no confirmation is needed.
    if is_demo:
        checks.append(
            {
                "id": "rights",
                "label_km": "សិទ្ធិប្រើប្រាស់",
                "label_en": "Rights confirmation",
                "status": "pass",
                "detail_km": "វីដេអូសាកល្បងរបស់ប្រព័ន្ធ — មិនមែនវីដេអូអ្នកដទៃទេ។",
            }
        )
    elif rights_confirmed:
        checks.append(
            {
                "id": "rights",
                "label_km": "សិទ្ធិប្រើប្រាស់",
                "label_en": "Rights confirmation",
                "status": "pass",
                "detail_km": "អ្នកបានបញ្ជាក់ថាមានសិទ្ធិប្រើវីដេអូនេះ។",
            }
        )
    else:
        score += 45
        checks.append(
            {
                "id": "rights",
                "label_km": "សិទ្ធិប្រើប្រាស់",
                "label_en": "Rights confirmation",
                "status": "fail",
                "detail_km": "មិនទាន់បានបញ្ជាក់ថាអ្នកមានសិទ្ធិប្រើវីដេអូនេះទេ។",
            }
        )
        reasons_km.append("មិនទាន់បានបញ្ជាក់សិទ្ធិប្រើវីដេអូនេះ។")

    # (b) Source: a URL from a drama/streaming host is third-party content.
    if source_type == "url":
        if _is_drama_domain(host):
            score += 25
            checks.append(
                {
                    "id": "source",
                    "label_km": "ប្រភពវីដេអូ",
                    "label_en": "Video source",
                    "status": "fail",
                    "detail_km": f"តំណពី {host or 'គេហទំព័រផ្សេង'} — ជាធម្មតាមានរឿង/កម្មវិធីដែលមានម្ចាស់សិទ្ធិ។",
                }
            )
            reasons_km.append(f"ប្រភពមកពី {host or 'គេហទំព័រដែលមានរឿងមានសិទ្ធិ'}។")
        elif host:
            score += 15
            checks.append(
                {
                    "id": "source",
                    "label_km": "ប្រភពវីដេអូ",
                    "label_en": "Video source",
                    "status": "warn",
                    "detail_km": f"តំណពី {host} — មិនអាចបញ្ជាក់ថាជាឆានែលផ្លូវការរបស់ម្ចាស់សិទ្ធិទេ។",
                }
            )
            reasons_km.append("ប្រភពមកពីតំណខាងក្រៅ មិនមែនឯកសាររបស់អ្នកផ្ទាល់។")
        else:
            score += 10
            checks.append(
                {
                    "id": "source",
                    "label_km": "ប្រភពវីដេអូ",
                    "label_en": "Video source",
                    "status": "warn",
                    "detail_km": "ប្រភពជាតំណ URL ប៉ុន្តែមិនឃើញអាសយដ្ឋានគេហទំព័រ។",
                }
            )
    elif source_type == "upload":
        checks.append(
            {
                "id": "source",
                "label_km": "ប្រភពវីដេអូ",
                "label_en": "Video source",
                "status": "pass",
                "detail_km": "ឯកសារដែលអ្នកបានបញ្ចូលដោយផ្ទាល់។",
            }
        )
    else:  # demo or unknown
        checks.append(
            {
                "id": "source",
                "label_km": "ប្រភពវីដេអូ",
                "label_en": "Video source",
                "status": "pass" if is_demo else "warn",
                "detail_km": (
                    "វីដេអូសាកល្បងរបស់ប្រព័ន្ធ។"
                    if is_demo
                    else "មិនដឹងប្រភពវីដេអូ — សូមពិនិត្យមុនពេលផុស។"
                ),
            }
        )
        if not is_demo:
            score += 5

    # (e) Uploader: unknown uploader means the channel cannot be checked.
    if source_type == "url":
        if uploader:
            checks.append(
                {
                    "id": "uploader",
                    "label_km": "អ្នកបញ្ចូលវីដេអូដើម",
                    "label_en": "Original uploader",
                    "status": "warn",
                    "detail_km": (
                        f"អ្នកបញ្ចូល៖ {uploader} — "
                        "មិនអាចបញ្ជាក់ថាជាឆានែលផ្លូវការរបស់ម្ចាស់សិទ្ធិទេ។"
                    ),
                }
            )
            score += 5
            reasons_km.append("មិនអាចបញ្ជាក់ថាអ្នកបញ្ចូលជាឆានែលផ្លូវការទេ។")
        else:
            score += 5
            checks.append(
                {
                    "id": "uploader",
                    "label_km": "អ្នកបញ្ចូលវីដេអូដើម",
                    "label_en": "Original uploader",
                    "status": "warn",
                    "detail_km": "មិនដឹងអ្នកណាជាអ្នកបញ្ចូលវីដេអូដើម។",
                }
            )
            reasons_km.append("មិនដឹងអ្នកណាជាអ្នកបញ្ចូលវីដេអូដើម។")

    # (c) Duration: a full episode / long video is much riskier than a clip.
    if duration >= LONG_VIDEO_SECONDS:
        score += 15
        full_episode = bool(
            source_duration and duration >= 0.8 * source_duration
        )
        if full_episode:
            score += 10
        checks.append(
            {
                "id": "duration",
                "label_km": "រយៈពេលវីដេអូ",
                "label_en": "Video duration",
                "status": "fail",
                "detail_km": (
                    "វីដេអូពេញមួយភាគ"
                    if full_episode
                    else "វីដេអូវែង (២០ នាទីឡើង)"
                )
                + " — ការផុសភាគពេញមានហានិភ័យខ្ពស់បំផុត។",
            }
        )
        reasons_km.append(
            "វីដេអូពេញមួយភាគ។" if full_episode else "វីដេអូវែង ២០ នាទីឡើង។"
        )
    elif duration < SHORT_CLIP_SECONDS and duration > 0:
        checks.append(
            {
                "id": "duration",
                "label_km": "រយៈពេលវីដេអូ",
                "label_en": "Video duration",
                "status": "pass",
                "detail_km": "វីដេអូខ្លី (ក្រោម ៣ នាទី) — ហានិភ័យទាបជាងភាគពេញ។",
            }
        )
    elif duration > 0:
        score += 5
        checks.append(
            {
                "id": "duration",
                "label_km": "រយៈពេលវីដេអូ",
                "label_en": "Video duration",
                "status": "warn",
                "detail_km": "វីដេអូមធ្យម (៣–២០ នាទី) — មិនមែនខ្លីទេ។",
            }
        )
    else:
        checks.append(
            {
                "id": "duration",
                "label_km": "រយៈពេលវីដេអូ",
                "label_en": "Video duration",
                "status": "warn",
                "detail_km": "មិនដឹងរយៈពេលវីដេអូ — មិនអាចវាយតម្លៃបានពេញលេញ។",
            }
        )
        score += 5

    # (d) Original audio in the export keeps the owner's audio in the file.
    include_source = bool(options.get("include_source"))
    try:
        original_volume = float(options.get("original_volume") or 0)
    except (TypeError, ValueError):
        original_volume = 0.0
    if include_source:
        score += 10
        checks.append(
            {
                "id": "original_audio",
                "label_km": "សំឡេងដើម",
                "label_en": "Original audio",
                "status": "warn",
                "detail_km": "ការនាំចេញរួមបញ្ចូលវីដេអូដើម — សំឡេង និងរូបភាពដើមនៅទាំងអស់។",
            }
        )
        reasons_km.append("ការនាំចេញរួមបញ្ចូលវីដេអូដើម។")
    elif original_volume > 0:
        score += 10
        checks.append(
            {
                "id": "original_audio",
                "label_km": "សំឡេងដើម",
                "label_en": "Original audio",
                "status": "warn",
                "detail_km": (
                    f"សំឡេងដើមនៅ {original_volume * 100:.0f}% ក្នុងការនាំចេញ "
                    "— សំឡេងដើមនៅតែជារបស់ម្ចាស់សិទ្ធិ។"
                ),
            }
        )
        reasons_km.append("ការនាំចេញនៅមានសំឡេងដើម។")
    else:
        checks.append(
            {
                "id": "original_audio",
                "label_km": "សំឡេងដើម",
                "label_en": "Original audio",
                "status": "pass",
                "detail_km": "ការនាំចេញមិនរួមបញ្ចូលសំឡេងដើម។",
            }
        )

    score = max(0, min(100, score))

    # Level: no rights confirmation on a real (non-demo) project is always
    # high — the score alone must not talk a user out of that warning.
    if not is_demo and not rights_confirmed:
        risk_level = "high"
    elif score >= 60:
        risk_level = "high"
    elif score >= 30:
        risk_level = "medium"
    else:
        risk_level = "low"

    if risk_level == "high":
        guidance_km = [
            "កុំផុសភាគពេញ ឬវីដេអូវែងជាសាធារណៈ — សាកល្បងត្រឹមខ្លីៗ ឬធ្វើតែសម្រាប់ខ្លួនឯង។",
            "បើវីដេអូនេះជារបស់អ្នកដទៃ សូមសុំការអនុញ្ញាតពីម្ចាស់សិទ្ធិជាមុន។",
            "ពិនិត្យច្បាប់របស់វេទិកាដែលអ្នកនឹងផុស (YouTube / Facebook / TikTok) អំពីវីដេអូដែលមានសិទ្ធិ។",
        ]
    elif risk_level == "medium":
        guidance_km = [
            "សាកល្បងកាត់ឲ្យខ្លី ហើយកុំរួមបញ្ចូលសំឡេងដើមបើអាចធ្វើបាន។",
            "រក្សាភស្តុតាងថាអ្នកមានសិទ្ធិប្រើវីដេអូនេះ (អាជ្ញាប័ណ្ណ / ការអនុញ្ញាត)។",
            "បើវេទិកាផ្ញើការព្រមាន សូមឈប់ផុស ហើយពិនិត្យឡើងវិញ។",
        ]
    else:
        guidance_km = [
            "ហានិភ័យទាប តែនៅតែត្រូវប្រុងប្រយ័ត្ន — រក្សាភស្តុតាងសិទ្ធិរបស់អ្នក។",
            "បើអ្នកផ្លាស់ប្តូរប្រភពវីដេអូ ឬបន្ថែមសំឡេងដើម សូមពិនិត្យម្តងទៀត។",
        ]

    if not reasons_km:
        reasons_km = ["មិនឃើញសញ្ញាហានិភ័យច្បាស់ពីប្រភព និងរយៈពេលវីដេអូ។"]

    return {
        "risk_level": risk_level,
        "score": score,
        "checks": checks,
        "reasons_km": reasons_km,
        "guidance_km": guidance_km,
        "disclaimer_km": DISCLAIMER_KM,
    }
