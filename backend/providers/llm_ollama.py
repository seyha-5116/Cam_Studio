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
) -> str | None:
    messages = []
    if system:
        messages.append({"role": "system", "content": system})
    messages.append({"role": "user", "content": prompt})
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            res = await client.post(
                f"{base_url.rstrip('/')}/api/chat",
                json={"model": model, "messages": messages, "stream": False},
            )
    except httpx.HTTPError as exc:
        raise LLMError("network", f"មិនអាចភ្ជាប់ទៅ Ollama បានទេ: {exc}") from exc
    if res.status_code >= 400:
        raise from_status(res.status_code, res.text)
    data = res.json()
    text = (data.get("message") or {}).get("content", "").strip()
    if not text:
        raise LLMError("empty", "Ollama ឆ្លើយតបទទេ។")
    return text
