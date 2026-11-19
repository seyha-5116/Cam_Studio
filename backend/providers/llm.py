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

from providers import llm_claude, llm_gemini, llm_ollama
from providers.llm_errors import LLMError

import httpx

DATA_DIR = Path(__file__).resolve().parents[2] / "data"
CACHE_DIR = DATA_DIR / "llm_cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)

DEFAULT_RPM = {"gemini": 12.0, "claude": 40.0, "ollama": 120.0}
DEFAULT_BURST = {"gemini": 3, "claude": 5, "ollama": 8}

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
    return str(settings.get("llm_model") or "gemini-3.5-flash-lite")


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
    model = _model(settings)
    client = _shared_client(provider)
    if provider == "gemini" and settings.get("gemini_api_key"):
        return await llm_gemini.complete(
            prompt, system, api_key=settings["gemini_api_key"], model=model,
            client=client,
        )
    if provider == "claude" and settings.get("claude_api_key"):
        return await llm_claude.complete(
            prompt, system, api_key=settings["claude_api_key"], model=model,
            client=client,
        )
    if provider == "ollama":
        return await llm_ollama.complete(
            prompt,
            system,
            base_url=settings.get("ollama_url", "http://127.0.0.1:11434"),
            model=model,
            client=client,
        )
    return None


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
    """Call the provider. Raises LLMError only after retries are exhausted."""
    if not is_live(settings):
        return None
    cached = _cache_get(prompt, system, settings)
    if cached:
        return cached
    provider = (settings.get("llm_provider") or "demo").lower()
    attempts = int(settings.get("llm_retries") or retries or 4)
    last: LLMError | None = None
    for attempt in range(max(1, attempts)):
        try:
            await _acquire(provider, settings)
            reply = await _call(prompt, system, settings)
            if not reply:
                raise LLMError("empty", "Provider ឆ្លើយតបទទេ។")
            _cache_put(prompt, system, settings, reply)
            return reply
        except LLMError as exc:
            last = exc
            if (
                exc.kind == "rate_limit"
                and exc.retry_after is not None
                and exc.retry_after > 60
            ):
                # Long provider cooldowns should be surfaced as a paused job;
                # keeping a stage marked "running" for several minutes looks
                # like a deadlock and cannot make the provider answer sooner.
                raise LLMError(
                    "quota",
                    "Provider requested a long rate-limit cooldown.",
                    retry_after=exc.retry_after,
                    status=exc.status,
                ) from exc
            if exc.kind in {"auth", "model"}:
                raise
            # A provider supplied Retry-After delay should be honored once.
            # If the very next call is still throttled, pause the job and keep
            # progress instead of accumulating several long silent sleeps.
            if exc.kind in {"quota", "rate_limit"} and attempt >= 1:
                raise
            if attempt >= attempts - 1:
                raise
            await asyncio.sleep(_backoff(attempt, exc))
        except Exception as exc:  # defensive: unexpected provider bug
            last = LLMError("unknown", str(exc))
            if attempt >= attempts - 1:
                raise last
            await asyncio.sleep(_backoff(attempt, last))
    raise last or LLMError("unknown", "LLM បរាជ័យ។")


async def test_connection(settings: dict[str, Any]) -> dict[str, Any]:
    """Tiny real call. Returns ok/latency or a Khmer error kind."""
    provider = (settings.get("llm_provider") or "demo").lower()
    model = _model(settings)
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
    provider = (settings.get("llm_provider") or "demo").lower()
    if provider == "gemini":
        return bool(settings.get("gemini_api_key"))
    if provider == "claude":
        return bool(settings.get("claude_api_key"))
    if provider == "ollama":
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
    return False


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
