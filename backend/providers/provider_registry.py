"""Provider registry + automatic fallback (P1).

Fallback order is configurable in Settings (``provider_order``); the
default is:

    1. Gemini (free tier) first
    2. local Ollama
    3. Claude, Groq, OpenRouter — ONLY when a key for that provider is
       configured. Keys are never invented, guessed, or defaulted.

On 429/quota/timeout the failing provider is put on cooldown (honouring
Retry-After) and the next provider in the order is tried automatically.
Each provider has its own token-bucket rate limiter so one provider's
limit never starves the others. This module never imports ``providers.llm``
(the dispatcher imports this module) to avoid a circular import.
"""
from __future__ import annotations

import asyncio
import time
from typing import Any

import httpx

from providers import llm_claude, llm_gemini, llm_nllb, llm_ollama
from providers.llm_errors import LLMError, from_status

KNOWN_PROVIDERS = ("gemini", "ollama", "nllb", "claude", "groq", "openrouter")

# Default fallback order: Gemini free tier first, local Ollama second,
# other keyed providers only if a key is configured (see is_configured).
DEFAULT_ORDER: list[str] = ["gemini", "ollama", "nllb", "claude", "groq", "openrouter"]

DEFAULT_RPM: dict[str, float] = {
    "gemini": 12.0,
    "ollama": 120.0,
    "nllb": 120.0,
    "claude": 40.0,
    "groq": 30.0,
    "openrouter": 60.0,
}
DEFAULT_BURST: dict[str, int] = {
    "gemini": 3,
    "ollama": 8,
    "nllb": 2,
    "claude": 5,
    "groq": 5,
    "openrouter": 5,
}

# Free-tier model defaults. Only used when the provider is configured;
# the user can override each one in Settings. Gemini's default is the
# model verified working for John's key (gemini-3.7-flash).
DEFAULT_MODELS: dict[str, str] = {
    "gemini": "gemini-3.7-flash",
    "ollama": "qwen2.5:7b",
    "nllb": "facebook/nllb-200-distilled-600M",
    "claude": "claude-sonnet-4-5",
    "groq": "llama-3.3-70b-versatile",
    "openrouter": "meta-llama/llama-3.3-70b-instruct:free",
}

_OPENAI_COMPATIBLE: dict[str, str] = {
    "groq": "https://api.groq.com/openai/v1/chat/completions",
    "openrouter": "https://openrouter.ai/api/v1/chat/completions",
}

_BUCKETS: dict[str, dict[str, float]] = {}
# provider -> epoch seconds until which it must not be tried again.
_COOLDOWNS: dict[str, float] = {}


def ordered_providers(settings: dict[str, Any]) -> list[str]:
    """Fallback order from settings, filtered to configured providers.

    A stored ``provider_order`` wins; otherwise DEFAULT_ORDER. Groq /
    OpenRouter / Claude only appear when a key is configured for them.
    Gemini appears when its key is configured; Ollama always appears
    (local service, availability is checked live at call time).
    """
    raw = settings.get("provider_order")
    order: list[str] = []
    if isinstance(raw, list):
        order = [str(p).lower() for p in raw if str(p).lower() in KNOWN_PROVIDERS]
    if not order:
        order = list(DEFAULT_ORDER)
    # Keep the user's order, then append any missing default provider so a
    # partially-saved order can never silently drop the fallback chain.
    for name in DEFAULT_ORDER:
        if name not in order:
            order.append(name)
    return [p for p in order if is_configured(p, settings)]


def is_configured(provider: str, settings: dict[str, Any]) -> bool:
    """True when the provider can be tried (key present, or local Ollama)."""
    provider = provider.lower()
    if provider == "gemini":
        return bool(settings.get("gemini_api_key"))
    if provider == "claude":
        return bool(settings.get("claude_api_key"))
    if provider == "groq":
        return bool(settings.get("groq_api_key"))
    if provider == "openrouter":
        return bool(settings.get("openrouter_api_key"))
    if provider == "ollama":
        return True
    if provider == "nllb":
        # Local model, no key: availability is checked live at call time
        # (first call downloads the model).
        return True
    return False


def has_any_provider(settings: dict[str, Any]) -> bool:
    return bool(ordered_providers(settings))


def model_for(provider: str, settings: dict[str, Any]) -> str:
    provider = provider.lower()
    if provider == "gemini":
        return str(settings.get("llm_model") or DEFAULT_MODELS["gemini"])
    key = f"{provider}_model"
    return str(settings.get(key) or DEFAULT_MODELS.get(provider, ""))


def record_cooldown(provider: str, seconds: float) -> float:
    """Mark a provider cooling down; returns the retry_at epoch."""
    retry_at = time.time() + max(0.0, float(seconds))
    _COOLDOWNS[provider.lower()] = retry_at
    return retry_at


def cooldown_remaining(provider: str) -> float:
    return max(0.0, _COOLDOWNS.get(provider.lower(), 0.0) - time.time())


def is_cooling_down(provider: str) -> bool:
    return cooldown_remaining(provider) > 0


def clear_cooldowns(providers: list[str] | tuple[str, ...] | None = None) -> None:
    """Forget local cooldowns after credentials or provider selection change."""
    if providers is None:
        _COOLDOWNS.clear()
        return
    for provider in providers:
        _COOLDOWNS.pop(str(provider).lower(), None)


def _rpm(provider: str, settings: dict[str, Any]) -> float:
    limits = settings.get("provider_limits")
    if isinstance(limits, dict) and provider in limits:
        try:
            return max(0.5, float(limits[provider]))
        except (TypeError, ValueError):
            pass
    specific = settings.get(f"llm_rpm_{provider}")
    if specific:
        try:
            return max(0.5, float(specific))
        except (TypeError, ValueError):
            pass
    if provider == "gemini":
        return float(settings.get("llm_rpm") or DEFAULT_RPM["gemini"])
    return DEFAULT_RPM.get(provider, 20.0)


async def acquire(provider: str, settings: dict[str, Any]) -> None:
    """Per-provider token bucket (req/min), so one provider's limit never
    blocks the others. Burst = bucket size."""
    provider = provider.lower()
    rpm = _rpm(provider, settings)
    burst = max(1, int(settings.get(f"llm_burst_{provider}") or DEFAULT_BURST.get(provider, 3)))
    rate = max(0.01, rpm / 60.0)
    bucket = _BUCKETS.setdefault(provider, {"tokens": float(burst), "ts": time.monotonic()})
    while True:
        now = time.monotonic()
        bucket["tokens"] = min(float(burst), bucket["tokens"] + (now - bucket["ts"]) * rate)
        bucket["ts"] = now
        if bucket["tokens"] >= 1.0:
            bucket["tokens"] -= 1.0
            return
        await asyncio.sleep(max(0.05, (1.0 - bucket["tokens"]) / rate))


async def _openai_compatible_complete(
    provider: str,
    prompt: str,
    system: str | None,
    *,
    api_key: str,
    model: str,
    timeout: float = 60,
    client: httpx.AsyncClient | None = None,
) -> str | None:
    """Groq / OpenRouter via their OpenAI-compatible chat endpoint."""
    if not api_key:
        raise LLMError("auth", f"មិនទាន់មាន API key សម្រាប់ {provider}។", missing_key=True, provider=provider)
    messages: list[dict[str, str]] = []
    if system:
        messages.append({"role": "system", "content": system})
    messages.append({"role": "user", "content": prompt})
    url = _OPENAI_COMPATIBLE[provider]
    try:
        if client is not None:
            res = await client.post(
                url,
                headers={"Authorization": f"Bearer {api_key}"},
                json={"model": model, "messages": messages},
                timeout=timeout,
            )
        else:
            async with httpx.AsyncClient(timeout=timeout) as owned:
                res = await owned.post(
                    url,
                    headers={"Authorization": f"Bearer {api_key}"},
                    json={"model": model, "messages": messages},
                )
    except httpx.HTTPError as exc:
        raise LLMError("network", f"មិនអាចភ្ជាប់ទៅ {provider} បានទេ: {exc}", provider=provider) from exc
    if res.status_code >= 400:
        retry = float(res.headers.get("retry-after") or 0) or None
        raise from_status(res.status_code, res.text, retry)
    data = res.json()
    choices = data.get("choices") or []
    text = ""
    if choices:
        text = str((choices[0].get("message") or {}).get("content") or "").strip()
    if not text:
        raise LLMError("empty", f"{provider} ឆ្លើយតបទទេ។", provider=provider)
    return text


async def call_provider(
    provider: str,
    prompt: str,
    system: str | None,
    settings: dict[str, Any],
    *,
    client: httpx.AsyncClient | None = None,
) -> str | None:
    """One call to one provider. Raises LLMError (with .provider set)."""
    provider = provider.lower()
    model = model_for(provider, settings)
    try:
        if provider == "gemini":
            key = settings.get("gemini_api_key") or ""
            if not key:
                raise LLMError("auth", "មិនទាន់មាន Gemini API key។", missing_key=True, provider=provider)
            return await llm_gemini.complete(
                prompt,
                system,
                api_key=key,
                model=model,
                quota_project=settings.get("gemini_quota_project") or None,
                client=client,
            )
        if provider == "claude":
            key = settings.get("claude_api_key") or ""
            if not key:
                raise LLMError("auth", "មិនទាន់មាន Claude API key។", missing_key=True, provider=provider)
            return await llm_claude.complete(prompt, system, api_key=key, model=model, client=client)
        if provider == "ollama":
            return await llm_ollama.complete(
                prompt,
                system,
                base_url=settings.get("ollama_url", "http://127.0.0.1:11434"),
                model=model,
                client=client,
            )
        if provider == "nllb":
            return await llm_nllb.complete(prompt, system, settings)
        if provider in _OPENAI_COMPATIBLE:
            key = settings.get(f"{provider}_api_key") or ""
            if not key:
                raise LLMError("auth", f"មិនទាន់មាន API key សម្រាប់ {provider}។", missing_key=True, provider=provider)
            return await _openai_compatible_complete(
                provider, prompt, system, api_key=key, model=model, client=client
            )
    except LLMError as exc:
        if exc.provider is None:
            exc.provider = provider
        raise
    raise LLMError("unknown", f"provider មិនស្គាល់: {provider}", provider=provider)


def provider_status(settings: dict[str, Any]) -> list[dict[str, Any]]:
    """Public per-provider status for the Settings UI (never includes keys)."""
    order = ordered_providers(settings)
    out: list[dict[str, Any]] = []
    for provider in KNOWN_PROVIDERS:
        out.append(
            {
                "id": provider,
                "configured": is_configured(provider, settings),
                "enabled": provider in order,
                "priority": order.index(provider) + 1 if provider in order else None,
                "model": model_for(provider, settings),
                "cooling_down": is_cooling_down(provider),
                "cooldown_remaining": int(cooldown_remaining(provider)),
            }
        )
    out.sort(key=lambda p: (p["priority"] is None, p["priority"] or 99))
    return out
