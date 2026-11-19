"""Isolated Demucs worker.

CUDA/cuDNN failures in native ML libraries can terminate the Python process
without a catchable exception. Running separation in a child process keeps the
API server alive and lets the parent retry on a safer device.
"""
from __future__ import annotations

import sys
from pathlib import Path


def main(argv: list[str]) -> int:
    if len(argv) != 4:
        print(
            "usage: demucs_worker <source.wav> <output_dir> <device> <model_cache>",
            file=sys.stderr,
        )
        return 2
    source, output_dir, device, model_cache = argv
    from pipeline.separate import _run_demucs

    stem = _run_demucs(
        Path(source), Path(output_dir), device, Path(model_cache)
    )
    print(f"RESULT:{stem}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
