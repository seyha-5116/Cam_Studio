"""Anthropic Claude provider (optional, paid)."""
from __future__ import annotations

import httpx

from providers.llm_errors import LLMError, from_status

ENDPOINT = "https://api.anthropic.com/v1/messages"


async def complete(
    prompt: str,
    system: str | None = None,
    *,
    api_key: str,
    model: str = "claude-haiku-5-5",
    timeout: float = 60,
    client: httpx.AsyncClient | None = None,
) -> str | None:
    """Call Claude. Pass a shared ``client`` to reuse one connection/session
    across many batch calls (providers/llm.py does this)."""
    if not api_key:
        raise LLMError("auth", "មិនទាន់មាន Claude API key។")
    payload: dict = {
        "model": model,
        "max_tokens": 2048,
        "messages": [{"role": "user", "content": prompt}],
    }
    if system:
        payload["system"] = system
    headers = {
        "x-api-key": api_key,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
    }
    try:
        if client is not None:
            res = await client.post(
                ENDPOINT, headers=headers, json=payload, timeout=timeout
            )
        else:
            async with httpx.AsyncClient(timeout=timeout) as owned:
                res = await owned.post(
                    ENDPOINT,
                    headers=headers,
                    json=payload,
                )
    except httpx.HTTPError as exc:
        raise LLMError("network", f"មិនអាចភ្ជាប់ទៅ Claude បានទេ: {exc}") from exc
    if res.status_code >= 400:
        retry = float(res.headers.get("retry-after") or 0) or None
        raise from_status(res.status_code, res.text, retry)
    data = res.json()
    blocks = data.get("content") or []
    text = "".join(b.get("text", "") for b in blocks if b.get("type") == "text").strip()
    if not text:
        raise LLMError("empty", "Claude ឆ្លើយតបទទេ។")
    return text
