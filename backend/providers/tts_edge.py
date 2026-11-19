"""Microsoft Edge neural TTS (free, unofficial) with safe fallback."""
from __future__ import annotations

import logging
from pathlib import Path
from uuid import uuid4

logger = logging.getLogger(__name__)

try:
    import edge_tts  # type: ignore
except Exception:  # pragma: no cover - optional dependency
    edge_tts = None


async def synthesize(
    text: str,
    voice: str,
    out_path: Path,
    *,
    rate: str = "+0%",
    pitch: str = "+0Hz",
    timeout: float = 20.0,
) -> bool:
    if edge_tts is None or not text.strip():
        return False
    out_path.parent.mkdir(parents=True, exist_ok=True)
    temp_path = out_path.with_name(
        f"{out_path.stem}.{uuid4().hex}.tmp{out_path.suffix}"
    )
    try:
        import asyncio

        async def _run() -> None:
            communicate = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch)
            await communicate.save(str(temp_path))

        await asyncio.wait_for(_run(), timeout=timeout)
        if not temp_path.is_file() or temp_path.stat().st_size <= 512:
            logger.warning("Edge TTS returned an empty or incomplete audio file for %s", voice)
            return False
        temp_path.replace(out_path)
        return True
    except Exception as exc:
        # Edge's handshake exception can include the full websocket URL and
        # ephemeral security tokens. Keep diagnostics useful without logging it.
        logger.warning("Edge TTS synthesis failed for %s (%s)", voice, type(exc).__name__)
        return False
    finally:
        try:
            if temp_path.exists():
                temp_path.unlink()
        except OSError:
            pass


def available() -> bool:
    return edge_tts is not None
