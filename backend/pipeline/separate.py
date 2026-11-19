"""Stage 1 - separate dialogue from music and ambient audio."""
from __future__ import annotations

import asyncio
import logging
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import wave
from pathlib import Path
from typing import Callable

import numpy as np

from pipeline.base import Reporter, audio_dir, project_dir
from providers import media

LOGGER = logging.getLogger(__name__)
MODEL = "htdemucs"
SEPARATION_TIMEOUT = 6 * 60 * 60
AUDIO_SAMPLE_RATE = 44100
SEPARATION_CHUNK_SECONDS = 60
_WORKER_LOCK = threading.Lock()
_ACTIVE_WORKERS: dict[str, subprocess.Popen] = {}
_CANCELLED_WORKERS: set[str] = set()


def cancel_worker(project_id: str) -> None:
    """Stop the active isolated Demucs child for a cancelled project."""
    with _WORKER_LOCK:
        _CANCELLED_WORKERS.add(project_id)
        process = _ACTIVE_WORKERS.get(project_id)
    if process and process.poll() is None:
        process.terminate()


def _cuda_available() -> bool:
    try:
        import torch

        return torch.cuda.is_available()
    except (ImportError, OSError, RuntimeError) as exc:
        LOGGER.warning("CUDA is unavailable for Demucs; using CPU: %s", exc)
        return False


def _run_demucs_isolated(
    source: Path,
    output_dir: Path,
    device: str,
    model_cache: Path,
    *,
    disable_cudnn: bool = False,
    progress_callback: Callable[[float, int, int], None] | None = None,
    project_id: str | None = None,
) -> Path:
    """Run Demucs in a child process so a native crash cannot stop the API."""
    backend = Path(__file__).resolve().parents[1]
    env = os.environ.copy()
    env.setdefault("PYTHONIOENCODING", "utf-8")
    env["KHMERDUB_DEMUCS_CUDNN"] = "0" if disable_cudnn else "1"
    command = [
        sys.executable,
        "-m",
        "pipeline.demucs_worker",
        str(source),
        str(output_dir),
        device,
        str(model_cache),
    ]
    LOGGER.info("Starting Demucs worker on %s", device)
    try:
        process = subprocess.Popen(
            command,
            cwd=str(backend),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
        )
    except OSError as exc:
        raise RuntimeError(f"Could not start the Demucs worker: {exc}") from exc
    if project_id:
        with _WORKER_LOCK:
            _ACTIVE_WORKERS[project_id] = process
    lines: list[str] = []
    deadline = time.monotonic() + SEPARATION_TIMEOUT + 60
    assert process.stdout is not None
    try:
        for line in process.stdout:
            lines.append(line.rstrip())
            if len(lines) > 500:
                del lines[:100]
            if line.startswith("PROGRESS:"):
                try:
                    _, done, total = line.strip().split(":", 2)
                    if progress_callback and int(total) > 0:
                        progress_callback(100 * int(done) / int(total), int(done), int(total))
                except (ValueError, TypeError):
                    LOGGER.debug("Ignoring malformed Demucs progress: %s", line.strip())
            if time.monotonic() >= deadline:
                process.kill()
                raise RuntimeError("Dialogue separation worker exceeded the six-hour limit.")
        returncode = process.wait(timeout=10)
        if project_id:
            with _WORKER_LOCK:
                if project_id in _CANCELLED_WORKERS:
                    raise asyncio.CancelledError
    except BaseException:
        if process.poll() is None:
            process.kill()
        process.wait()
        raise
    finally:
        if project_id:
            with _WORKER_LOCK:
                if _ACTIVE_WORKERS.get(project_id) is process:
                    _ACTIVE_WORKERS.pop(project_id, None)
        if process.stdout:
            process.stdout.close()
    if returncode != 0:
        detail = "\n".join(lines).strip()
        raise RuntimeError(
            f"Demucs worker on {device} exited with code "
            f"{returncode}: {detail[-3000:]}"
        )
    for line in reversed(lines):
        if line.startswith("RESULT:"):
            stem = Path(line[len("RESULT:") :].strip())
            if stem.is_file():
                return stem
            break
    raise RuntimeError(
        "Demucs worker finished without writing a background stem."
    )


def _run_demucs(
    source: Path,
    output_dir: Path,
    device: str,
    model_cache: Path,
) -> Path:
    import torch

    if os.getenv("KHMERDUB_DEMUCS_CUDNN") == "0":
        # Some Windows CUDA installs crash while lazily loading cuDNN. Native
        # CUDA kernels are slower but avoid that DLL entirely.
        torch.backends.cudnn.enabled = False
    model_cache.mkdir(parents=True, exist_ok=True)
    model = _load_demucs_model(model_cache)
    model.cpu()
    model.eval()
    if model.samplerate != AUDIO_SAMPLE_RATE or model.audio_channels != 2:
        raise RuntimeError(
            "Demucs model must support stereo audio at 44.1 kHz."
        )
    if "vocals" not in model.sources:
        raise RuntimeError("The Demucs model does not provide a vocals stem.")

    frame_count, mean, std = _audio_statistics(source)
    background = output_dir / MODEL / source.stem / "no_vocals.wav"
    background.parent.mkdir(parents=True, exist_ok=True)
    temporary_background = background.with_name("no_vocals.tmp.wav")
    if std <= 1e-8:
        shutil.copyfile(source, temporary_background)
        os.replace(temporary_background, background)
        return background

    ffmpeg = media.ensure_ffmpeg()
    writer = subprocess.Popen(
        [
            ffmpeg,
            "-y",
            "-v",
            "error",
            "-f",
            "f32le",
            "-ar",
            str(AUDIO_SAMPLE_RATE),
            "-ac",
            "2",
            "-i",
            "pipe:0",
            "-c:a",
            "pcm_f32le",
            "-f",
            "wav",
            str(temporary_background),
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    if writer.stdin is None:
        raise RuntimeError("Could not open the FFmpeg audio input pipe.")

    source_indices = [
        index for index, name in enumerate(model.sources) if name != "vocals"
    ]
    deadline = time.monotonic() + SEPARATION_TIMEOUT
    try:
        with torch.no_grad():
            total_chunks = (frame_count + AUDIO_SAMPLE_RATE * SEPARATION_CHUNK_SECONDS - 1) // (AUDIO_SAMPLE_RATE * SEPARATION_CHUNK_SECONDS)
            for index, audio in enumerate(_audio_chunks(source), start=1):
                if time.monotonic() >= deadline:
                    raise RuntimeError(
                        "Dialogue separation exceeded the six-hour limit."
                    )
                normalized = (audio - mean) / std
                estimates = _apply_demucs_model(model, normalized, device)
                background_audio = estimates[source_indices].sum(dim=0)
                background_audio.mul_(std).add_(mean)
                raw_audio = (
                    background_audio.detach()
                    .to(device="cpu", dtype=torch.float32)
                    .transpose(0, 1)
                    .contiguous()
                    .numpy()
                    .astype("<f4", copy=False)
                    .tobytes()
                )
                writer.stdin.write(raw_audio)
                print(f"PROGRESS:{index}:{total_chunks}", flush=True)
                if index % 10 == 0:
                    LOGGER.info("Separated %d of %d audio chunks", index, total_chunks)
        writer.stdin.close()
        stderr = writer.stderr.read().decode("utf-8", errors="replace")
        returncode = writer.wait()
    except Exception:
        if writer.poll() is None:
            writer.kill()
        writer.wait()
        if temporary_background.exists():
            temporary_background.unlink()
        raise
    finally:
        if writer.stderr:
            writer.stderr.close()
    if returncode:
        if temporary_background.exists():
            temporary_background.unlink()
        raise RuntimeError(
            "FFmpeg could not write the Demucs background stem: "
            + (stderr[-2000:] if stderr else f"exit code {returncode}")
        )
    os.replace(temporary_background, background)
    return background


def _load_demucs_model(model_cache: Path):
    os.environ["TORCH_HOME"] = str(model_cache)
    from demucs.pretrained import get_model

    return get_model(MODEL)


def _apply_demucs_model(model, audio, device: str):
    from demucs.apply import apply_model

    # Balanced retains the original 0.25 overlap. Quality adds one shift pass.
    shifts = max(0, min(1, int(os.getenv("KHMERDUB_DEMUCS_SHIFTS", "0"))))
    try:
        overlap = float(os.getenv("KHMERDUB_DEMUCS_OVERLAP", "0.25"))
    except ValueError:
        overlap = 0.25
    overlap = max(0.0, min(0.25, overlap))
    return apply_model(
        model,
        audio[None],
        device=device,
        shifts=shifts,
        split=True,
        overlap=overlap,
        progress=False,
        segment=4,
    )[0]


def _audio_statistics(source: Path) -> tuple[int, float, float]:
    total_frames = 0
    total = 0.0
    total_squares = 0.0
    with wave.open(str(source), "rb") as audio_file:
        channels = audio_file.getnchannels()
        sample_width = audio_file.getsampwidth()
        sample_rate = audio_file.getframerate()
        if (
            channels != 2
            or sample_width != 2
            or sample_rate != AUDIO_SAMPLE_RATE
        ):
            raise RuntimeError(
                "Dialogue separation requires stereo 44.1 kHz PCM16 audio."
            )
        chunk_frames = sample_rate * SEPARATION_CHUNK_SECONDS
        while raw_audio := audio_file.readframes(chunk_frames):
            samples = (
                np.frombuffer(raw_audio, dtype="<i2").reshape(-1, channels)
                .astype(np.float64)
                / 32768.0
            )
            mono = samples.mean(axis=1)
            total_frames += len(mono)
            total += mono.sum()
            total_squares += np.square(mono).sum()
    if total_frames == 0:
        raise RuntimeError("The extracted stereo audio is empty.")
    mean = total / total_frames
    variance = max(
        0.0,
        (total_squares - total * total / total_frames) / max(total_frames - 1, 1),
    )
    return total_frames, mean, variance**0.5


def _audio_chunks(source: Path):
    import torch

    with wave.open(str(source), "rb") as audio_file:
        chunk_frames = AUDIO_SAMPLE_RATE * SEPARATION_CHUNK_SECONDS
        while raw_audio := audio_file.readframes(chunk_frames):
            samples = (
                np.frombuffer(raw_audio, dtype="<i2")
                .reshape(-1, 2)
                .astype(np.float32)
                .T.copy()
                / 32768.0
            )
            yield torch.from_numpy(samples)


def _separate(
    source: Path, audio_folder: Path, model_cache: Path | None = None,
    progress_callback: Callable[[float, int, int], None] | None = None,
    preset: str = "balanced",
    project_id: str | None = None,
) -> Path:
    if project_id:
        with _WORKER_LOCK:
            _CANCELLED_WORKERS.discard(project_id)
    model_cache = model_cache or audio_folder.parent / "models" / "torch"
    model_cache.mkdir(parents=True, exist_ok=True)
    requested = os.getenv("KHMERDUB_DEMUCS_DEVICE", "auto").strip().lower()
    os.environ["KHMERDUB_DEMUCS_OVERLAP"] = "0.25"
    os.environ["KHMERDUB_DEMUCS_SHIFTS"] = "1" if preset == "quality" else "0"
    use_cuda = requested not in {"cpu", "false", "0"} and _cuda_available()
    attempts: list[tuple[str, bool]] = []
    if use_cuda:
        attempts.append(("cuda", False))
        attempts.append(("cuda", True))
    attempts.append(("cpu", False))
    with tempfile.TemporaryDirectory(
        prefix="demucs-", dir=str(audio_folder)
    ) as temporary:
        work = Path(temporary)
        audio_input = work / "source_stereo.wav"
        media.extract_stereo_audio(source, audio_input)
        stem = None
        last_error: Exception | None = None
        for index, (device, disable_cudnn) in enumerate(attempts):
            if project_id:
                with _WORKER_LOCK:
                    if project_id in _CANCELLED_WORKERS:
                        raise asyncio.CancelledError
            try:
                worker_options = {"disable_cudnn": disable_cudnn}
                if progress_callback is not None:
                    worker_options["progress_callback"] = progress_callback
                if project_id is not None:
                    worker_options["project_id"] = project_id
                stem = _run_demucs_isolated(
                    audio_input,
                    work / f"stems-{index}",
                    device,
                    model_cache,
                    **worker_options,
                )
                break
            except Exception as exc:
                if project_id:
                    with _WORKER_LOCK:
                        if project_id in _CANCELLED_WORKERS:
                            raise asyncio.CancelledError from exc
                last_error = exc
                LOGGER.warning(
                    "Demucs attempt %d/%d on %s failed: %s",
                    index + 1,
                    len(attempts),
                    device,
                    str(exc)[-1500:],
                )
        if stem is None:
            raise RuntimeError(
                "Dialogue separation failed on every available device. "
                f"Last error: {last_error}"
            )
        target = audio_folder / "background.wav"
        temporary_target = audio_folder / "background.wav.tmp"
        shutil.copyfile(stem, temporary_target)
        os.replace(temporary_target, target)
        return target


async def run(project: dict, report: Reporter) -> None:
    source_path = project.get("source_path")
    if not source_path:
        await report(100)
        return
    source = project_dir(project["id"]) / source_path
    if not source.is_file():
        raise RuntimeError("Source video is missing; cannot separate its dialogue.")
    if not media.has_audio(source):
        await report(100)
        return

    folder = audio_dir(project["id"])
    background = folder / "background.wav"
    preset = str(project.get("speed_preset") or "balanced").lower()
    if background.is_file() and background.stat().st_size > 44:
        duration = await asyncio.to_thread(media.clip_duration, background)
        preset_file = background.with_suffix(".preset")
        cached_preset = preset_file.read_text(encoding="utf-8").strip() if preset_file.exists() else "balanced"
        if duration and duration > 0 and cached_preset == preset:
            await report(100)
            return

    if preset == "fast":
        # Fast mode keeps an export-compatible full-length background WAV using
        # FFmpeg only. The original dialogue remains, so dubbed mixes may include it.
        temporary = background.with_name("background.fast.tmp.wav")
        await report(3)
        await asyncio.to_thread(media.extract_stereo_audio, source, temporary)
        os.replace(temporary, background)
        background.with_suffix(".preset").write_text("fast", encoding="utf-8")
        await report(100)
        return

    await report(1)
    model_cache = project_dir(project["id"]).parents[1] / "models" / "torch"
    loop = asyncio.get_running_loop()

    def progress(pct: float, done: int, total: int) -> None:
        future = asyncio.run_coroutine_threadsafe(
            report(max(1, min(99, pct)), items_done=done, items_total=total, substage="demucs_chunk"),
            loop,
        )
        # Wait so updates remain ordered and are persisted at the stage reporter's throttle.
        future.result()

    await asyncio.to_thread(_separate, source, folder, model_cache, progress, preset, project["id"])
    background.with_suffix(".preset").write_text(preset, encoding="utf-8")
    await report(100)
