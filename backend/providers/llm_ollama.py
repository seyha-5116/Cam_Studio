"""Local Ollama provider (optional, fully offline)."""
from __future__ import annotations

import httpx

from providers.llm_errors import LLMError, from_status


async def complete(
    prompt: str,
    system: str | None = None,
    *,
    base_url: str = "http://127.0.0.1:11434",
    model: str = "qwen2.5:7b",
    timeout: float = 90,
    client: httpx.AsyncClient | None = None,
) -> str | None:
    """Call Ollama. Pass a shared ``client`` to reuse one connection/session
    across many batch calls (providers/llm.py does this)."""
    messages = []
    if system:
        messages.append({"role": "system", "content": system})
    messages.append({"role": "user", "content": prompt})
    url = f"{base_url.rstrip('/')}/api/chat"
    body = {"model": model, "messages": messages, "stream": False}
    try:
        if client is not None:
            res = await client.post(url, json=body, timeout=timeout)
        else:
            async with httpx.AsyncClient(timeout=timeout) as owned:
                res = await owned.post(url, json=body)
    except httpx.HTTPError as exc:
        raise LLMError("network", f"មិនអាចភ្ជាប់ទៅ Ollama បានទេ: {exc}") from exc
    if res.status_code >= 400:
        raise from_status(res.status_code, res.text)
    data = res.json()
    text = (data.get("message") or {}).get("content", "").strip()
    if not text:
        raise LLMError("empty", "Ollama ឆ្លើយតបទទេ។")
    return text
