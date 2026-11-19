"""Hardware detection, language voting and pre-start estimates (G5)."""
from __future__ import annotations

import os
import subprocess
from typing import Any

import config


def hardware() -> dict[str, Any]:
    cores = os.cpu_count() or 1
    ram_gb = 0.0
    try:  # psutil is optional
        import psutil  # type: ignore

        ram_gb = round(psutil.virtual_memory().total / (1024**3), 1)
    except Exception:
        try:
            import ctypes

            class _Mem(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            stat = _Mem()
            stat.dwLength = ctypes.sizeof(_Mem)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat))
            ram_gb = round(stat.ullTotalPhys / (1024**3), 1)
        except Exception:
            ram_gb = 0.0

    gpu: dict[str, Any] = {"name": None, "vram_gb": 0.0, "cuda": False}
    try:
        proc = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.total",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=4,
        )
        line = (proc.stdout or "").strip().splitlines()[0]
        name, vram = [p.strip() for p in line.split(",")[:2]]
        gpu = {"name": name, "vram_gb": round(float(vram) / 1024, 1), "cuda": True}
    except Exception:
        try:
            import torch  # type: ignore

            if torch.cuda.is_available():
                props = torch.cuda.get_device_properties(0)
                gpu = {
                    "name": props.name,
                    "vram_gb": round(props.total_memory / (1024**3), 1),
                    "cuda": True,
                }
        except Exception:
            pass

    if gpu["name"]:
        from providers.stt import cuda_runtime_status

        runtime = cuda_runtime_status()
        gpu["cuda"] = bool(runtime.get("available"))
        if runtime.get("detail"):
            gpu["runtime_error"] = runtime["detail"]

    return {"cpu_cores": cores, "ram_gb": ram_gb, "gpu": gpu}


def recommend_whisper(hw: dict[str, Any]) -> dict[str, str]:
    vram = float((hw.get("gpu") or {}).get("vram_gb") or 0)
    if (hw.get("gpu") or {}).get("cuda"):
        if vram >= 8:
            return {"model": "large-v3", "device": "cuda", "compute": "float16"}
        if vram >= 6:
            return {"model": "medium", "device": "cuda", "compute": "int8_float16"}
        return {"model": "small", "device": "cuda", "compute": "int8_float16"}
    return {"model": "small", "device": "cpu", "compute": "int8"}


MODEL_DOWNLOAD_MB = {
    "tiny": 75,
    "base": 145,
    "small": 490,
    "medium": 1500,
    "large-v3": 3100,
}

SPEECH_RATIO = 0.55  # fraction of the video that usually contains speech


def estimate(
    *,
    duration: float,
    hw: dict[str, Any],
    stt_model: str,
    llm_live: bool,
    segment_count: int | None = None,
) -> dict[str, Any]:
    duration = max(0.0, float(duration or 0))
    speech = duration * SPEECH_RATIO
    gpu = bool((hw.get("gpu") or {}).get("cuda"))
    speed = 14.0 if gpu else 1.4  # seconds of audio per CPU/GPU second (conservative)
    if stt_model in {"tiny", "base"} and not gpu:
        speed = 2.6 if stt_model == "tiny" else 2.0
    if stt_model in {"medium", "large-v3"} and gpu:
        speed = 9.0

    stt_seconds = speech / max(0.1, speed)
    tts_seconds = speech * 0.55
    estimated_segments = segment_count or int(speech / 4)
    llm_calls = max(
        1,
        (estimated_segments + config.LLM_BATCH_SIZE - 1) // config.LLM_BATCH_SIZE,
    )
    batch_seconds = 6.0 if gpu else 9.0
    batch_waves = (llm_calls + config.LLM_BATCH_CONCURRENCY - 1) // config.LLM_BATCH_CONCURRENCY
    llm_seconds = batch_waves * batch_seconds
    stages = {
        "ingest": max(8.0, duration * 0.05),
        "separate": max(4.0, duration * 0.02),
        "stt": stt_seconds,
        "diarize": max(3.0, duration * 0.01),
        "translate": llm_seconds,
        "refine": llm_seconds * 0.8,
        "verify": llm_seconds * 0.5,
        "tts": tts_seconds,
        "style": max(2.0, duration * 0.005),
        "timing": max(2.0, duration * 0.005),
        "render": max(10.0, duration * 0.08),
    }
    total = sum(stages.values())
    download_mb = MODEL_DOWNLOAD_MB.get(stt_model, 500)
    return {
        "duration": round(duration, 1),
        "speech_seconds": round(speech, 1),
        "hardware": hw,
        "stt": {
            "model": stt_model,
            "download_mb": download_mb,
        },
        "disk_need_gb": round(max(1.0, (download_mb / 1024.0) + 0.5), 1),
        "stages_seconds": {k: int(v) for k, v in stages.items()},
        "total_seconds": int(total),
        "llm_calls": llm_calls,
        "llm_live": llm_live,
        "source": "estimate",
    }


def language_vote(
    samples: list[dict[str, Any]],
    *,
    mixed_threshold: float = 0.25,
) -> dict[str, Any]:
    """Majority vote weighted by speech seconds × confidence.

    samples: [{"lang": "zh", "confidence": 0.9, "seconds": 600}, ...]
    """
    weights: dict[str, float] = {}
    total = 0.0
    for sample in samples:
        lang = str(sample.get("lang") or "unknown")
        seconds = max(0.0, float(sample.get("seconds") or 0))
        conf = max(0.0, min(1.0, float(sample.get("confidence") or 0)))
        weight = max(0.01, seconds) * max(0.01, conf)
        weights[lang] = weights.get(lang, 0.0) + weight
        total += weight
    if not weights or total <= 0:
        return {"lang": "unknown", "confidence": 0.0, "mixed": False, "shares": {}}
    best = max(weights, key=weights.get)
    shares = {k: round(v / total, 3) for k, v in sorted(weights.items(), key=lambda kv: -kv[1])}
    confidence = round(weights[best] / total, 3)
    mixed = len(shares) > 1 and max(shares.values()) < (1 - mixed_threshold)
    return {"lang": best, "confidence": confidence, "mixed": mixed, "shares": shares}
