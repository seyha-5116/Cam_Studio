"""Stage 7 - voice styling / prosody shaping."""
from __future__ import annotations

from pipeline.base import Reporter


async def run(project: dict, report: Reporter) -> None:
    await report(100)
