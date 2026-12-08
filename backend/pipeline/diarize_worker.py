"""Isolated SpeechBrain speaker-embedding worker.

CUDA/cuDNN failures in native ML libraries can terminate the Python process
without a catchable exception. Running embedding extraction in a child process
keeps the API server alive and lets the parent retry without cuDNN or on CPU.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import numpy as np


def _load_windows(input_path: Path) -> list[tuple[dict, np.ndarray]]:
    with np.load(input_path, allow_pickle=False) as data:
        audio_concat = np.asarray(data["audio_concat"], dtype=np.float32)
        lengths = [int(length) for length in data["lengths"]]
    windows: list[tuple[dict, np.ndarray]] = []
    offset = 0
    for length in lengths:
        windows.append(({}, np.array(audio_concat[offset : offset + length], copy=True)))
        offset += length
    return windows


def _run_worker(
    input_path: Path, output_path: Path, cache_dir: Path, device: str
) -> Path:
    import torch

    if os.getenv("KHMERDUB_DIARIZE_CUDNN") == "0":
        # Some Windows CUDA setups crash when loading cuDNN alongside other
        # native runtimes; disabling cuDNN lets PyTorch fall back to native kernels.
        torch.backends.cudnn.enabled = False

    from pipeline.diarize import _encode_windows, _load_encoder

    windows = _load_windows(input_path)
    encoder = _load_encoder(cache_dir, device)
    embeddings = _encode_windows(encoder, windows)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_name(f"{output_path.stem}.tmp{output_path.suffix}")
    np.savez_compressed(tmp_path, embeddings=np.asarray(embeddings, dtype=np.float32))
    os.replace(tmp_path, output_path)
    return output_path


def main(argv: list[str]) -> int:
    if len(argv) != 4:
        print(
            "usage: diarize_worker <input.npz> <output.npz> <cache_dir> <device>",
            file=sys.stderr,
        )
        return 2
    input_path, output_path, cache_dir, device = argv
    result = _run_worker(Path(input_path), Path(output_path), Path(cache_dir), device)
    print(f"RESULT:{result}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
