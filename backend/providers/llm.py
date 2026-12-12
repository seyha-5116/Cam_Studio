"""Provider dispatcher with rate limiting, retries and an on-disk cache."""
from __future__ import annotations

import asyncio
import hashlib
import json
import random
import re
import time
from pathlib import Path
from typing import Any

from providers import llm_claude, llm_gemini, llm_nllb, llm_ollama, provider_registry
from providers.llm_errors import LLMError

import httpx

DATA_DIR = Path(__file__).resolve().parents[2] / "data"
CACHE_DIR = DATA_DIR / "llm_cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)

DEFAULT_RPM = {"gemini": 12.0, "claude": 40.0, "ollama": 120.0, "nllb": 120.0}
DEFAULT_BURST = {"gemini": 3, "claude": 5, "ollama": 8, "nllb": 2}

_BUCKETS: dict[str, dict[str, float]] = {}

# One shared httpx client per provider per event loop, reused across all
# batched translate/refine/verify calls so thousands of segments do not pay
# a fresh connection + TLS handshake per LLM request. Keyed by event loop
# because a client created on a dead loop must never be reused.
_SHARED_CLIENTS: dict[tuple[str, int], httpx.AsyncClient] = {}


def _shared_client(provider: str) -> httpx.AsyncClient:
    loop = asyncio.get_running_loop()
    key = (provider, id(loop))
    client = _SHARED_CLIENTS.get(key)
    if client is None or client.is_closed:
        # Drop clients bound to other (possibly closed) loops; httpx pools
        # hold no explicit loop reference, but a stale pool can keep dead
        # sockets, so one live client per loop is the safe rule.
        for old_key in [k for k in _SHARED_CLIENTS if k[0] == provider]:
            _SHARED_CLIENTS.pop(old_key, None)
        client = httpx.AsyncClient()
        _SHARED_CLIENTS[key] = client
    return client


def _model(settings: dict[str, Any]) -> str:
    return str(settings.get("llm_model") or "gemini-3.7-flash")


def _cache_path(prompt: str, system: str | None, settings: dict[str, Any]) -> Path:
    provider = (settings.get("llm_provider") or "demo").lower()
    raw = "\x1f".join([provider, _model(settings), system or "", prompt])
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    return CACHE_DIR / digest[:2] / f"{digest}.json"


def _cache_get(prompt: str, system: str | None, settings: dict[str, Any]) -> str | None:
    if not settings.get("llm_cache", True):
        return None
    path = _cache_path(prompt, system, settings)
    if not path.exists():
        return None
    try:
        return str(json.loads(path.read_text(encoding="utf-8")).get("text") or "") or None
    except Exception:
        return None


def _cache_put(prompt: str, system: str | None, settings: dict[str, Any], text: str) -> None:
    if not settings.get("llm_cache", True) or not text:
        return
    path = _cache_path(prompt, system, settings)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps(
                {
                    "provider": settings.get("llm_provider"),
                    "model": _model(settings),
                    "text": text,
                    "created_at": time.time(),
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
    except Exception:
        pass


async def _acquire(provider: str, settings: dict[str, Any]) -> None:
    """Token bucket: refill continuously, burst = bucket size."""
    rpm = float(settings.get("llm_rpm") or DEFAULT_RPM.get(provider, 20.0))
    burst = int(settings.get("llm_burst") or DEFAULT_BURST.get(provider, 3))
    burst = max(1, burst)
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


async def _call(prompt: str, system: str | None, settings: dict[str, Any]) -> str | None:
    provider = (settings.get("llm_provider") or "demo").lower()
    return await _call_for(provider, prompt, system, settings)


async def _call_for(
    provider: str, prompt: str, system: str | None, settings: dict[str, Any]
) -> str | None:
    """One call to one named provider (P1 fallback target)."""
    # NLLB makes no HTTP calls (local model), so it needs no shared client:
    # building one would pointlessly fail on machines with a broken proxy env.
    client = None if provider == "nllb" else _shared_client(provider)
    return await provider_registry.call_provider(
        provider, prompt, system, settings, client=client
    )


def _backoff(attempt: int, exc: LLMError) -> float:
    if exc.retry_after:
        return min(300.0, max(0.5, float(exc.retry_after)))
    if exc.kind == "network":
        # Transient DNS, proxy, and socket failures can outlast the short
        # backoff used for malformed/empty model replies. Give the service
        # time to recover before pausing an otherwise healthy pipeline.
        return min(30.0, 5.0 * (2**attempt)) + random.uniform(0, 1.0)
    if exc.kind == "rate_limit":
        return min(120.0, 10.0 * (2**attempt)) + random.uniform(0, 1.5)
    base = min(30.0, 1.5 ** attempt)
    return base + random.uniform(0, base * 0.4)


async def complete(
    prompt: str,
    system: str | None,
    settings: dict[str, Any],
    *,
    retries: int | None = None,
) -> str | None:
    """Call the provider, falling back automatically (P1).

    Tries providers in the configured fallback order (Gemini first,
    Ollama second, keyed providers after). On 429/quota/timeout the
    failing provider is put on cooldown and the next one is tried.
    Raises LLMError only after every configured provider is exhausted;
    the raised error carries ``.provider`` and ``.error_code`` for the
    job's single error_code (P3). Raises a missing-key LLMError when no
    provider is configured at all — callers must not mistake that for a
    rate limit. Returns None only for the demo engine (no live provider
    selected), preserving the old demo behaviour.
    """
    if not is_live(settings) and not provider_registry.has_any_provider(settings):
        return None
    if not _any_live(settings):
        raise LLMError(
            "auth",
            "មិនទាន់មាន API key សម្រាប់ AI provider ណាមួយទេ។",
            missing_key=True,
        )
    cached = _cache_get(prompt, system, settings)
    if cached:
        return cached
    attempts = int(settings.get("llm_retries") or retries or 4)
    order = provider_registry.ordered_providers(settings)
    # The explicitly selected provider (if configured) always goes first,
    # then the rest of the fallback order.
    selected = (settings.get("llm_provider") or "demo").lower()
    if selected in order:
        order = [selected] + [p for p in order if p != selected]
    errors: list[LLMError] = []
    for provider in order:
        if provider_registry.is_cooling_down(provider):
            continue
        provider_settings = dict(settings)
        if provider != selected:
            provider_settings["llm_provider"] = provider
        last: LLMError | None = None
        for attempt in range(max(1, attempts)):
            try:
                await provider_registry.acquire(provider, settings)
                reply = await _call_for(provider, prompt, system, provider_settings)
                if not reply:
                    raise LLMError("empty", "Provider ឆ្លើយតបទទេ។", provider=provider)
                _cache_put(prompt, system, provider_settings, reply)
                return reply
            except LLMError as exc:
                last = exc
                if exc.provider is None:
                    exc.provider = provider
                if exc.kind in {"quota", "rate_limit"}:
                    # Honour Retry-After, cool this provider down, and try
                    # the next provider instead of sleeping through the
                    # whole cooldown when a fallback exists.
                    retry_after = exc.retry_after or 60.0
                    provider_registry.record_cooldown(provider, retry_after)
                    break
                if exc.kind in {"auth", "model"}:
                    # Wrong key / unknown model for this provider: another
                    # provider may still work. Remember and move on.
                    break
                if exc.kind == "network" and attempt >= min(attempts, 4) - 1:
                    # Give transient 503s and transport failures a bounded
                    # exponential-backoff window before trying fallbacks.
                    break
                if attempt >= attempts - 1:
                    break
                await asyncio.sleep(_backoff(attempt, exc))
            except Exception as exc:  # defensive: unexpected provider bug
                last = LLMError("unknown", str(exc), provider=provider)
                if attempt >= attempts - 1:
                    break
                await asyncio.sleep(_backoff(attempt, last))
        if last is not None:
            errors.append(last)
    if not errors:
        raise LLMError("unknown", "LLM បរាជ័យ។")
    # Prefer surfacing a rate-limit/quota error (it tells the user to wait)
    # over an auth/network error from a fallback that was only tried second.
    for preferred in ("rate_limit", "quota"):
        for err in errors:
            if err.kind == preferred:
                raise err
    # A missing key anywhere means "no usable provider": surface that
    # instead of a downstream network error from trying Ollama while it
    # is not running.
    for err in errors:
        if err.kind == "auth" and err.missing_key:
            raise err
    raise errors[0]


async def test_connection(settings: dict[str, Any]) -> dict[str, Any]:
    """Tiny real call. Returns ok/latency or a Khmer error kind.

    P9: callers must pass FRESHLY re-read settings (db.get_settings()
    after any save + migrate_stored_models()) — this function never
    caches a key or model, so a changed key is tested, not the old one.
    """
    provider = (settings.get("llm_provider") or "demo").lower()
    model = provider_registry.model_for(provider, settings)
    if provider == "demo":
        return {
            "ok": False,
            "provider": provider,
            "model": model,
            "latency_ms": 0,
            "error_kind": "not_configured",
            "message_km": "Demo engine មិនត្រូវការ API key។ សូមជ្រើស Gemini, Claude ឬ Ollama។",
        }
    started = time.perf_counter()
    try:
        if provider == "gemini":
            reply = await llm_gemini.complete(
                "Reply with the single word OK.", None,
                api_key=settings.get("gemini_api_key") or "",
                model=model, timeout=20,
            )
        elif provider == "claude":
            reply = await llm_claude.complete(
                "Reply with the single word OK.", None,
                api_key=settings.get("claude_api_key") or "",
                model=model, timeout=20,
            )
        elif provider == "ollama":
            reply = await llm_ollama.complete(
                "Reply with the single word OK.", None,
                base_url=settings.get("ollama_url") or "http://127.0.0.1:11434",
                model=model, timeout=20,
            )
        elif provider == "nllb":
            # Local model: translate one Chinese line and check Khmer output.
            reply = await llm_nllb.test(settings)
        else:
            raise LLMError("unknown", "provider មិនស្គាល់")
        latency = int((time.perf_counter() - started) * 1000)
        return {
            "ok": bool(reply),
            "provider": provider,
            "model": model,
            "latency_ms": latency,
            "reply_preview": (reply or "")[:80],
            "error_kind": None,
            "message_km": f"ភ្ជាប់បានជោគជ័យ ({latency} ms)។",
        }
    except LLMError as exc:
        latency = int((time.perf_counter() - started) * 1000)
        return {
            "ok": False,
            "provider": provider,
            "model": model,
            "latency_ms": latency,
            "error_kind": exc.kind,
            "message_km": _khmer_error(exc.kind, str(exc)),
        }
    except Exception as exc:
        latency = int((time.perf_counter() - started) * 1000)
        return {
            "ok": False,
            "provider": provider,
            "model": model,
            "latency_ms": latency,
            "error_kind": "unknown",
            "message_km": f"តេស្តបរាជ័យ: {exc}",
        }


def _khmer_error(kind: str, detail: str) -> str:
    return {
        "auth": "API key មិនត្រឹមត្រូវ ឬផុតកំណត់។ សូមបង្កើត key ថ្មី។",
        "quota": "Quota ឬ rate limit អស់ហើយ។ សូមរង់ចាំ ឬបង្កើនកំណត់ RPM។",
        "rate_limit": "Provider កំពុងកំណត់ចំនួនសំណើ។ សូមរង់ចាំឱ្យ cooldown ផុត រួចសាកម្ដងទៀត។",
        "model": "រកមិនឃើញឈ្មោះ model នេះ។ សូមពិនិត្យឈ្មោះ model។",
        "network": "គ្មានការភ្ជាប់បណ្តាញ ឬ server មិនអាចទាក់ទងបាន។",
    }.get(kind, detail or "មានបញ្ហាមិនស្គាល់។")


def is_live(settings: dict[str, Any]) -> bool:
    """True when an AI provider could answer right now.

    This used to check only the *active* provider, so a saved Gemini key
    was invisible while the provider selector still said Demo (or Ollama
    while Ollama was down): every screen kept reporting "no API key" even
    though Translate itself already falls back across providers (P1).
    The active provider is checked first; a key saved for any other
    provider (or a reachable Ollama) counts too, so the status signal
    finally agrees with what Translate can actually do.
    """
    provider = (settings.get("llm_provider") or "demo").lower()
    if provider == "gemini":
        if settings.get("gemini_api_key"):
            return True
    elif provider == "claude":
        if settings.get("claude_api_key"):
            return True
    elif provider in {"groq", "openrouter"}:
        if settings.get(f"{provider}_api_key"):
            return True
    elif provider == "ollama":
        if _ollama_reachable(settings):
            return True
    elif provider == "nllb":
        if llm_nllb.is_available():
            return True
    return _any_live(settings)


def _ollama_reachable(settings: dict[str, Any]) -> bool:
    url = settings.get("ollama_url") or "http://127.0.0.1:11434"
    try:
        from urllib.parse import urlparse
        import socket

        parsed = urlparse(url)
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or 11434
        with socket.create_connection((host, port), timeout=0.35):
            return True
    except Exception:
        return False


def _any_live(settings: dict[str, Any]) -> bool:
    """True when at least one configured provider could answer right now:
    any keyed provider with a key, or a reachable Ollama."""
    for provider in ("gemini", "claude", "groq", "openrouter"):
        if settings.get(f"{provider}_api_key"):
            return True
    if (settings.get("llm_provider") or "").lower() == "nllb" and llm_nllb.is_available():
        return True
    return _ollama_reachable(settings)


def repair_json(text: str) -> Any:
    """Best-effort JSON extraction from an LLM reply."""
    if not text:
        return None
    cleaned = text.strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        return json.loads(cleaned)
    except Exception:
        pass
    match = re.search(r"\{.*\}", cleaned, re.DOTALL)
    if match:
        candidate = match.group(0)
        candidate = candidate.replace(",}", "}").replace(",]", "]")
        try:
            return json.loads(candidate)
        except Exception:
            return None
    return None
