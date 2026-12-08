"""Google Gemini provider."""
from __future__ import annotations

import json
import re

import httpx

from providers.llm_errors import LLMError, from_status

ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"


async def complete(
    prompt: str,
    system: str | None = None,
    *,
    api_key: str,
    model: str = "gemini-3.7-flash",
    quota_project: str | None = None,
    timeout: float = 45,
    client: httpx.AsyncClient | None = None,
) -> str | None:
    """Call Gemini. Pass a shared ``client`` to reuse one connection/session
    across many batch calls (providers/llm.py does this); otherwise a
    short-lived client is created per call as before."""
    if not api_key:
        raise LLMError("auth", "មិនទាន់មាន Gemini API key។")
    payload: dict = {"contents": [{"role": "user", "parts": [{"text": prompt}]}]}
    headers = {"x-goog-user-project": quota_project} if quota_project else None
    if system:
        payload["systemInstruction"] = {"parts": [{"text": system}]}
    try:
        if client is not None:
            res = await client.post(
                ENDPOINT.format(model=model),
                params={"key": api_key},
                headers=headers,
                json=payload,
                timeout=timeout,
            )
        else:
            async with httpx.AsyncClient(timeout=timeout) as owned:
                res = await owned.post(
                    ENDPOINT.format(model=model),
                    params={"key": api_key},
                    headers=headers,
                    json=payload,
                )
    except httpx.HTTPError as exc:
        raise LLMError("network", f"មិនអាចភ្ជាប់ទៅ Gemini បានទេ: {exc}") from exc
    if res.status_code >= 400:
        retry = float(res.headers.get("retry-after") or 0) or None
        message = ""
        try:
            payload = res.json()
            error = payload.get("error") if isinstance(payload, dict) else None
            message = str(error.get("message") or "") if isinstance(error, dict) else ""
            for detail in (error.get("details") or []) if isinstance(error, dict) else []:
                if not isinstance(detail, dict):
                    continue
                delay = detail.get("retryDelay") or detail.get("retry_delay")
                if retry is None and isinstance(delay, str):
                    match = re.fullmatch(r"\s*(\d+(?:\.\d+)?)s\s*", delay)
                    if match:
                        retry = float(match.group(1))
        except (ValueError, TypeError):
            message = res.text
        lowered = message.lower()
        if res.status_code == 429:
            kind = "rate_limit" if retry or any(
                marker in lowered
                for marker in ("per minute", "per-minute", "retry in", "requests per")
            ) else "quota"
            raise LLMError(
                kind,
                "Gemini rate limit reached." if kind == "rate_limit" else "Gemini quota exhausted.",
                retry_after=retry,
                status=res.status_code,
            )
        raise from_status(res.status_code, res.text, retry)
    data = res.json()
    candidates = data.get("candidates") or []
    if not candidates:
        raise LLMError("empty", "Gemini មិនបានឆ្លើយតប។")
    parts = candidates[0].get("content", {}).get("parts", [])
    text = "".join(p.get("text", "") for p in parts).strip()
    if not text:
        raise LLMError("empty", "Gemini ឆ្លើយតបទទេ។")
    return text
