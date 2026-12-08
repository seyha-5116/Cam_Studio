"""Microsoft Edge neural TTS (free, unofficial) with safe fallback."""
from __future__ import annotations

import asyncio
import logging
import re
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

logger = logging.getLogger(__name__)

# Last typed failure from synthesize()/synthesize_strict(), so the bool API
# can stay backwards compatible while callers (pipeline/tts.py) still learn
# whether a failure was rate-limited, a timeout, a network error, or permanent.
last_error: TTSError | None = None

try:
    import edge_tts  # type: ignore
except Exception:  # pragma: no cover - optional dependency
    edge_tts = None


class TTSError(Exception):
    """Typed Edge TTS failure so callers can tell retryable from permanent.

    kind is one of "rate_limited" | "timeout" | "network" | "invalid".
    Only the first three are worth retrying; "invalid" (bad voice/text or a
    rejected request) fails fast after a single attempt.
    """

    RETRYABLE_KINDS = frozenset({"rate_limited", "timeout", "network"})

    def __init__(
        self,
        message: str,
        *,
        kind: str = "network",
        retry_after: float | None = None,
    ) -> None:
        super().__init__(message)
        self.kind = kind
        self.retry_after = retry_after

    @property
    def retryable(self) -> bool:
        return self.kind in self.RETRYABLE_KINDS


class TTSRateLimitError(TTSError):
    """Edge TTS refused requests because of quota/rate limiting (HTTP 429/403)."""

    def __init__(self, message: str = "Edge TTS rate limit exceeded", *, retry_after: float | None = None) -> None:
        super().__init__(message, kind="rate_limited", retry_after=retry_after)


_RETRY_AFTER_RE = re.compile(r"retry[- ]after[:\s]*(\d+(?:\.\d+)?)", re.IGNORECASE)


def _retry_after_from(exc: BaseException) -> float | None:
    """Best-effort Retry-After (seconds) from an exception or its response."""
    for source in (exc, getattr(exc, "response", None)):
        if source is None:
            continue
        headers = getattr(source, "headers", None)
        if isinstance(headers, dict):
            for key, value in headers.items():
                if str(key).lower() == "retry-after":
                    try:
                        return max(0.0, float(value))
                    except (TypeError, ValueError):
                        pass
                    # Retry-After may also be an HTTP-date (RFC 7231
                    # §7.1.3): return the seconds until that moment.
                    try:
                        from email.utils import parsedate_to_datetime

                        dt = parsedate_to_datetime(str(value))
                    except (TypeError, ValueError, OverflowError):
                        return None
                    if dt is None:
                        return None
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=timezone.utc)
                    return max(
                        0.0, (dt - datetime.now(timezone.utc)).total_seconds()
                    )
        match = _RETRY_AFTER_RE.search(str(getattr(source, "detail", "") or "") or str(source))
        if match:
            try:
                return max(0.0, float(match.group(1)))
            except ValueError:
                return None
    return None


def _status_of(exc: BaseException) -> int | None:
    for source in (exc, getattr(exc, "response", None)):
        status = getattr(source, "status", None) or getattr(source, "status_code", None)
        if isinstance(status, int):
            return status
        text = str(source)
        match = re.search(r"\b(429|403|401|400|404|500|502|503)\b", text)
        if match:
            return int(match.group(1))
    return None


def classify_error(exc: BaseException) -> TTSError:
    """Map a raw Edge TTS exception onto a typed, retry-aware TTSError."""
    retry_after = _retry_after_from(exc)
    status = _status_of(exc)
    text = str(exc).lower()
    if status in {429, 403} or "too many requests" in text or "rate limit" in text:
        return TTSRateLimitError(str(exc) or "Edge TTS rate limit exceeded", retry_after=retry_after)
    if isinstance(exc, (asyncio.TimeoutError, TimeoutError)) or "timed out" in text or "timeout" in text:
        return TTSError(str(exc) or "Edge TTS timed out", kind="timeout", retry_after=retry_after)
    if status in {400, 401, 404} or "invalid" in text or "unsupported voice" in text or "bad request" in text:
        return TTSError(str(exc) or "Edge TTS rejected the request", kind="invalid")
    if any(
        marker in text
        for marker in (
            "connection",
            "network",
            "socket",
            "dns",
            "name resolution",
            "reset by peer",
            "broken pipe",
            "websocket",
            "handshake",
            "ssl",
            "eof",
        )
    ) or status in {500, 502, 503}:
        return TTSError(str(exc) or "Edge TTS network failure", kind="network", retry_after=retry_after)
    if isinstance(exc, OSError):
        return TTSError(str(exc) or "Edge TTS I/O failure", kind="network", retry_after=retry_after)
    return TTSError(str(exc) or "Edge TTS failed", kind="network", retry_after=retry_after)


async def synthesize_strict(
    text: str,
    voice: str,
    out_path: Path,
    *,
    rate: str = "+0%",
    pitch: str = "+0Hz",
    timeout: float = 60.0,
) -> bool:
    """Synthesize to ``out_path`` (atomically) or raise a typed TTSError.

    Returns False only when the provider is unavailable or the text is empty;
    any failure while talking to Edge raises TTSError so the caller can decide
    whether to retry, pause the job (rate limits), or flag the segment.
    """
    if edge_tts is None or not text.strip():
        return False
    global last_error
    last_error = None
    out_path.parent.mkdir(parents=True, exist_ok=True)
    temp_path = out_path.with_name(
        f"{out_path.stem}.{uuid4().hex}.tmp{out_path.suffix}"
    )
    try:
        async def _run() -> None:
            communicate = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch)
            await communicate.save(str(temp_path))

        await asyncio.wait_for(_run(), timeout=timeout)
        if not temp_path.is_file() or temp_path.stat().st_size <= 512:
            logger.warning("Edge TTS returned an empty or incomplete audio file for %s", voice)
            last_error = TTSError("Edge TTS returned an empty audio file", kind="network")
            raise last_error
        temp_path.replace(out_path)
        return True
    except TTSError as exc:
        last_error = exc
        raise
    except Exception as exc:
        # Edge's handshake exception can include the full websocket URL and
        # ephemeral security tokens. Keep diagnostics useful without logging it.
        logger.warning("Edge TTS synthesis failed for %s (%s)", voice, type(exc).__name__)
        last_error = classify_error(exc)
        raise last_error from exc
    finally:
        try:
            if temp_path.exists():
                temp_path.unlink()
        except OSError:
            pass


async def synthesize(
    text: str,
    voice: str,
    out_path: Path,
    *,
    rate: str = "+0%",
    pitch: str = "+0Hz",
    timeout: float = 60.0,
) -> bool:
    """Backwards-compatible bool API: False on any failure (see synthesize_strict)."""
    try:
        return await synthesize_strict(
            text, voice, out_path, rate=rate, pitch=pitch, timeout=timeout
        )
    except TTSError:
        return False


def available() -> bool:
    return edge_tts is not None
