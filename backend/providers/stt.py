"""Speech-to-text provider (faster-whisper) with lazy loading."""
from __future__ import annotations

import logging
import os
import re
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any, Callable

import config

_MODEL_LOCK = threading.RLock()
_MODELS: dict[str, Any] = {}
_LOG = logging.getLogger(__name__)
_DLL_DIRECTORY_HANDLES: list[Any] = []
_CUDA_DLL_HANDLES: list[Any] = []
_DLL_LOCK = threading.Lock()
_DLL_DIRS_REGISTERED = False
_TORCH_CUDNN_PRELOADED = False
_CUDA_STATUS_LOCK = threading.Lock()
_CUDA_STATUS: dict[str, Any] | None = None


def _register_nvidia_runtime_dirs() -> None:
    """Make optional NVIDIA pip runtime DLLs visible to Windows loaders.

    When PyTorch CUDA is installed alongside CTranslate2/nvidia-cudnn-cu12,
    loading CTranslate2's stripped or newer ``cudnn64_9.dll`` first can cause
    PyTorch to abort later with ``Could not load symbol cudnnGetLibConfig``.
    Register ``torch/lib`` and preload its ``cudnn64_9.dll`` first so both
    CTranslate2 and PyTorch share a compatible cuDNN runtime.
    """
    global _DLL_DIRS_REGISTERED, _TORCH_CUDNN_PRELOADED
    if not hasattr(os, "add_dll_directory"):
        return
    with _DLL_LOCK:
        if _DLL_DIRS_REGISTERED:
            return
        if os.name == "nt":
            import ctypes

            for root in sys.path:
                torch_lib = Path(root) / "torch" / "lib"
                torch_cudnn = torch_lib / "cudnn64_9.dll"
                if torch_cudnn.is_file():
                    try:
                        _DLL_DIRECTORY_HANDLES.append(os.add_dll_directory(str(torch_lib)))
                        _CUDA_DLL_HANDLES.append(ctypes.WinDLL(str(torch_cudnn)))
                        _TORCH_CUDNN_PRELOADED = True
                        break
                    except OSError:
                        _LOG.debug("Unable to preload PyTorch cuDNN from %s", torch_lib)
        libraries = ("cublas", "cuda_nvrtc") if _TORCH_CUDNN_PRELOADED else ("cublas", "cudnn", "cuda_nvrtc")
        for root in sys.path:
            package_root = Path(root) / "nvidia"
            for library in libraries:
                for folder in ("bin", "lib"):
                    directory = package_root / library / folder
                    if directory.is_dir():
                        try:
                            _DLL_DIRECTORY_HANDLES.append(
                                os.add_dll_directory(str(directory))
                            )
                        except OSError:
                            _LOG.debug("Unable to register CUDA library path %s", directory)
        _DLL_DIRS_REGISTERED = True


def cuda_runtime_status(*, refresh: bool = False) -> dict[str, Any]:
    """Check that the NVIDIA driver and CUDA libraries required by CTranslate2 load."""
    global _CUDA_STATUS
    with _CUDA_STATUS_LOCK:
        if _CUDA_STATUS is not None and not refresh:
            return dict(_CUDA_STATUS)

        status: dict[str, Any]
        try:
            _register_nvidia_runtime_dirs()
            import ctranslate2  # type: ignore

            device_count = int(ctranslate2.get_cuda_device_count())
            if device_count < 1:
                status = {
                    "available": False,
                    "device_count": 0,
                    "detail": "No CUDA device is available to CTranslate2.",
                }
            else:
                import ctypes

                libraries = (
                    ("cublas64_12.dll", "cudnn64_9.dll")
                    if os.name == "nt"
                    else ("libcublas.so.12", "libcudnn.so.9")
                )
                loader = ctypes.WinDLL if os.name == "nt" else ctypes.CDLL
                _CUDA_DLL_HANDLES.extend(loader(name) for name in libraries)
                status = {"available": True, "device_count": device_count}
        except Exception as exc:
            status = {
                "available": False,
                "device_count": 0,
                "detail": str(exc),
            }

        _CUDA_STATUS = status
        return dict(status)


def _cuda_runtime_error(exc: Exception) -> bool:
    message = str(exc).lower()
    return any(
        marker in message
        for marker in ("cublas", "cudnn", "cuda driver", "cuda runtime")
    )


def _cpu_model(size: str, *, local_files_only: bool = False) -> tuple[Any, str]:
    """Load an int8 CPU model, falling back to tiny when memory is tight."""
    from faster_whisper import WhisperModel  # type: ignore

    sizes = [size] + (["tiny"] if size != "tiny" else [])
    last_error: Exception | None = None
    with _MODEL_LOCK:
        for model_size in sizes:
            key = f"{model_size}:cpu:int8"
            if key in _MODELS:
                return _MODELS[key], model_size
            try:
                _MODELS[key] = WhisperModel(
                    model_size,
                    device="cpu",
                    compute_type="int8",
                    # A single thread makes long projects needlessly slow on
                    # CPU-only systems. Cap parallelism to keep the desktop
                    # usable while still using modern multi-core processors.
                    cpu_threads=max(1, min(os.cpu_count() or 1, 8)),
                    num_workers=1,
                    local_files_only=local_files_only or model_size != size,
                )
                if model_size != size:
                    _LOG.warning(
                        "Insufficient memory for the %s Whisper model; using tiny on CPU",
                        size,
                    )
                return _MODELS[key], model_size
            except Exception as exc:
                last_error = exc
                if model_size == size and size != "tiny" and "mkl_malloc" in str(exc).lower():
                    continue
                raise
    assert last_error is not None
    raise last_error


def _resolve_compute(device: str, compute: str | None) -> str:
    """Resolve "auto" compute the same way everywhere: float16 on CUDA, int8 on CPU."""
    compute = compute or config.WHISPER_COMPUTE
    if compute == "auto":
        cuda_available = device != "cpu" and cuda_runtime_status()["available"]
        return "float16" if cuda_available else "int8"
    return compute


def _cache_key(size: str, device: str, compute: str | None) -> str:
    """The exact key get_model() uses, so CPU fallbacks are found again."""
    return f"{size}:{device}:{_resolve_compute(device, compute)}"


def import_status() -> dict[str, Any]:
    try:
        import faster_whisper  # type: ignore  # noqa: F401

        return {"ok": True}
    except Exception as exc:
        return {
            "ok": False,
            "error": "faster-whisper មិនទាន់ដំឡើង (pip install faster-whisper)",
            "detail": str(exc),
        }


def get_model(size: str | None = None, device: str | None = None, compute: str | None = None) -> Any:
    _register_nvidia_runtime_dirs()
    from faster_whisper import WhisperModel  # type: ignore

    size = size or config.WHISPER_MODEL
    device = device or config.WHISPER_DEVICE
    compute = _resolve_compute(device, compute)
    key = _cache_key(size, device, compute)
    with _MODEL_LOCK:
        if key not in _MODELS:
            if device == "auto":
                cuda = cuda_runtime_status()
                if not cuda["available"]:
                    _LOG.warning(
                        "CUDA runtime is unavailable; using CPU int8 for Whisper: %s",
                        cuda.get("detail", "CUDA libraries are unavailable"),
                    )
                    _MODELS[key], _actual_size = _cpu_model(size)
                    return _MODELS[key]
            try:
                _MODELS[key] = WhisperModel(size, device=device, compute_type=compute)
            except Exception as exc:
                if device != "auto" or not _cuda_runtime_error(exc):
                    raise
                _LOG.warning(
                    "CUDA runtime is unavailable; falling back to CPU int8 for Whisper: %s",
                    exc,
                )
                cpu_model, _actual_size = _cpu_model(size)
                _MODELS[key] = cpu_model
        return _MODELS[key]


def _transcribe(
    audio: Any,
    *,
    size: str | None,
    device: str | None,
    compute: str | None,
    progress: Callable[[float], None] | None = None,
    duration_seconds: float | None = None,
    **options: Any,
) -> tuple[list[Any], Any]:
    """Run all inference and retry on CPU if auto-selected CUDA is unusable."""
    model = get_model(size, device, compute)

    def collect(segments: Any) -> list[Any]:
        collected = []
        for segment in segments:
            collected.append(segment)
            if progress and duration_seconds and duration_seconds > 0:
                pct = min(99.0, max(0.0, float(segment.end) / duration_seconds * 100))
                progress(pct)
        return collected

    try:
        segments, info = model.transcribe(audio, **options)
        return collect(segments), info
    except Exception as exc:
        effective_device = device or config.WHISPER_DEVICE
        if effective_device != "auto" or not _cuda_runtime_error(exc):
            raise
        size = size or config.WHISPER_MODEL
        _LOG.warning(
            "CUDA inference is unavailable; retrying this audio on CPU int8: %s",
            exc,
        )
        cpu_model, actual_size = _cpu_model(size)
        with _MODEL_LOCK:
            # Same cache-key fix as the tiny fallback below: remember the CPU
            # model under the requested key so the next chunk does not retry
            # the failed CUDA load.
            _MODELS[_cache_key(size, effective_device, compute)] = cpu_model
        try:
            segments, info = cpu_model.transcribe(audio, **options)
            return collect(segments), info
        except Exception as cpu_exc:
            if actual_size == "tiny" or "mkl_malloc" not in str(cpu_exc).lower():
                raise
            _LOG.warning("CPU memory is tight; retrying with the tiny Whisper model")
        cpu_model, actual_size = _cpu_model("tiny", local_files_only=True)
        with _MODEL_LOCK:
            # Cache the tiny CPU fallback under the exact key get_model()
            # resolves for this request. The old code stored it under the
            # unresolved "auto" compute value, so the next call never hit
            # this entry and reloaded (and re-failed) the CUDA model.
            _MODELS[_cache_key(size, effective_device, compute)] = cpu_model
        segments, info = cpu_model.transcribe(audio, **options)
        return collect(segments), info


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip())


def _decode_audio(
    audio_path: Path,
    *,
    start: float = 0,
    duration: float | None = None,
) -> Any:
    """Decode audio with FFmpeg and return 16 kHz mono float samples.

    Passing a NumPy array to faster-whisper bypasses its PyAV file decoder.
    This also avoids a compatibility error seen with newer PyAV releases,
    where ``av.open(..., metadata_errors=...)`` is no longer accepted.
    """
    import numpy as np

    from providers import media

    args = [media.ensure_ffmpeg(), "-v", "error", "-nostdin"]
    if start > 0:
        args.extend(["-ss", str(start)])
    args.extend(["-i", str(audio_path)])
    if duration is not None:
        args.extend(["-t", str(duration)])
    args.extend(["-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"])
    try:
        proc = subprocess.run(args, capture_output=True, timeout=60 * 30, check=False)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError("FFmpeg audio decoding timed out") from exc
    if proc.returncode != 0:
        detail = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg could not decode audio: {detail[-1000:]}")
    samples = np.frombuffer(proc.stdout, dtype="<f4")
    if samples.size == 0:
        raise RuntimeError(f"No audio samples were decoded from {audio_path.name}")
    return samples


def detect_language(
    audio_path: Path,
    *,
    start: float = 0,
    window: float = 20,
    size: str | None = None,
    device: str | None = None,
    compute: str | None = None,
) -> dict[str, Any] | None:
    """Detect the spoken language on a short window (no full transcript)."""
    audio = _decode_audio(audio_path, start=start, duration=window)
    segments, info = _transcribe(
        audio,
        size=size,
        device=device,
        compute=compute,
        language=None,
        vad_filter=True,
        beam_size=1,
    )
    for _ in segments:
        break
    lang = getattr(info, "language", None)
    prob = float(getattr(info, "language_probability", 0.0) or 0.0)
    if not lang:
        return None
    return {"lang": lang, "confidence": prob, "seconds": window}


def _transcribe_samples(
    audio: Any,
    *,
    language: str = "zh",
    size: str | None = None,
    device: str | None = None,
    compute: str | None = None,
    progress: Callable[[float], None] | None = None,
) -> list[dict[str, Any]]:
    """Run inference on already-decoded 16 kHz mono samples (shared body)."""
    duration_seconds = len(audio) / 16000
    last_progress = 0.0

    def report_progress(pct: float) -> None:
        nonlocal last_progress
        if progress and pct >= last_progress + 1:
            last_progress = pct
            progress(pct)

    segments, _info = _transcribe(
        audio,
        size=size,
        device=device,
        compute=compute,
        progress=report_progress,
        duration_seconds=duration_seconds,
        language=None if language in {"auto", ""} else language,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 400},
        no_speech_threshold=0.6,
        condition_on_previous_text=False,
        # Greedy decoding is far faster than beam search for subtitle STT
        # and, with temperature 0, deterministic; word timestamps are unused.
        beam_size=1,
        temperature=0.0,
        word_timestamps=False,
    )
    out: list[dict[str, Any]] = []
    last_text = ""
    for seg in segments:
        text = _clean(getattr(seg, "text", ""))
        if not text:
            continue
        if text == last_text:  # repeated-line hallucination filter
            continue
        if getattr(seg, "no_speech_prob", 0.0) and seg.no_speech_prob > 0.85 and len(text) < 3:
            continue
        last_text = text
        out.append({"start": float(seg.start), "end": float(seg.end), "text": text})
    return out


def transcribe(
    audio_path: Path,
    *,
    language: str = "zh",
    size: str | None = None,
    device: str | None = None,
    compute: str | None = None,
    progress: Callable[[float], None] | None = None,
) -> list[dict[str, Any]]:
    """Transcribe one audio file. Timestamps are relative to the file start."""
    audio = _decode_audio(audio_path)
    return _transcribe_samples(
        audio,
        language=language,
        size=size,
        device=device,
        compute=compute,
        progress=progress,
    )


def transcribe_window(
    audio_path: Path,
    *,
    start: float = 0.0,
    duration: float | None = None,
    language: str = "zh",
    size: str | None = None,
    device: str | None = None,
    compute: str | None = None,
    progress: Callable[[float], None] | None = None,
) -> list[dict[str, Any]]:
    """Transcribe one window of an already-extracted WAV, without slicing it.

    Decodes only [start, start + duration) straight from the full audio, so
    STT no longer writes a per-chunk WAV with FFmpeg and then decodes that
    file a second time. Returned timestamps are relative to the window start.
    The Whisper model stays cached across calls (see get_model()).
    """
    audio = _decode_audio(audio_path, start=start, duration=duration)
    return _transcribe_samples(
        audio,
        language=language,
        size=size,
        device=device,
        compute=compute,
        progress=progress,
    )
