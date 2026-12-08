"""Stage 1 - separate dialogue from music and ambient audio."""
from __future__ import annotations

import asyncio
import logging
import os
import queue
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import wave
from pathlib import Path
from typing import Callable

import numpy as np

import db
from pipeline.base import Reporter, audio_dir, project_dir
from providers import media

LOGGER = logging.getLogger(__name__)
MODEL = "htdemucs"
SEPARATION_TIMEOUT = 6 * 60 * 60
# Kill the worker if it prints no PROGRESS: line for this long: a stalled
# worker that never prints again used to block on the stdout iterator
# forever, so the six-hour deadline was never evaluated.
SEPARATION_STALL_SECONDS = 10 * 60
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


def cuda_runtime_status() -> dict:
    available = _cuda_available()
    return {
        "available": available,
        "device_count": 1 if available else 0,
        "detail": "CUDA GPU available for Demucs" if available else "CPU mode",
    }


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
    """Run Demucs in a child process so a native crash cannot stop the API.

    The worker's stdout is read through a queue with a timeout instead of a
    blocking ``for line in process.stdout`` loop: the old loop only checked
    the deadline when a line arrived, so a worker that stalled without
    printing blocked forever and the deadline was never evaluated. A
    watchdog thread kills the worker at the deadline, and the reader loop
    below also kills it if no ``PROGRESS:`` line arrives for
    SEPARATION_STALL_SECONDS. Progress reporting and the RESULT:/PROGRESS:
    worker protocol are otherwise unchanged.
    """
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

    # Reader thread: drains stdout into a queue so the main thread never
    # blocks on a pipe read. A None sentinel marks end-of-stream.
    line_queue: queue.Queue[str | None] = queue.Queue()
    reader_stop = threading.Event()

    def _reader() -> None:
        try:
            assert process.stdout is not None
            for line in process.stdout:
                line_queue.put(line)
        except Exception:
            LOGGER.debug("Demucs stdout reader ended", exc_info=True)
        finally:
            line_queue.put(None)
            reader_stop.set()

    reader = threading.Thread(target=_reader, daemon=True, name="demucs-stdout-reader")
    reader.start()

    # Watchdog thread: kills the worker at the deadline even if the main
    # thread is busy, so the deadline is enforced independently of output.
    watchdog_stop = threading.Event()

    def _deadline_watchdog() -> None:
        remaining = deadline - time.monotonic()
        if remaining > 0:
            watchdog_stop.wait(timeout=remaining)
        if watchdog_stop.is_set():
            return
        if process.poll() is None:
            LOGGER.warning("Demucs worker exceeded the six-hour limit; killing it.")
            process.kill()

    watchdog = threading.Thread(
        target=_deadline_watchdog, daemon=True, name="demucs-deadline-watchdog"
    )
    watchdog.start()

    last_progress_at = time.monotonic()

    def _check_limits() -> None:
        now = time.monotonic()
        if now >= deadline:
            process.kill()
            raise RuntimeError(
                "ការបំបែកសំឡេងយូរពេក (លើស 6 ម៉ោង) ហើយត្រូវបានបញ្ឈប់។ "
                "សូមសាកល្បងម្តងទៀតដោយជ្រើស speed preset 'fast' ឬប្រើកុំព្យូទ័រដែលមាន GPU។"
            )
        if now - last_progress_at >= SEPARATION_STALL_SECONDS:
            process.kill()
            raise RuntimeError(
                "កម្មករបំបែកសំឡេងមិនមានចលនា 10 នាទីហើយ (គ្មានព័ត៌មានវឌ្ឍនភាព) "
                "ហើយត្រូវបានបញ្ឈប់។ សូមសាកល្បងម្តងទៀត។"
            )

    try:
        while True:
            try:
                line = line_queue.get(timeout=1.0)
            except queue.Empty:
                _check_limits()
                if process.poll() is not None and reader_stop.is_set():
                    break
                continue
            if line is None:
                break
            lines.append(line.rstrip())
            if len(lines) > 500:
                del lines[:100]
            if line.startswith("PROGRESS:"):
                last_progress_at = time.monotonic()
                try:
                    _, done, total = line.strip().split(":", 2)
                    if progress_callback and int(total) > 0:
                        progress_callback(100 * int(done) / int(total), int(done), int(total))
                except (ValueError, TypeError):
                    LOGGER.debug("Ignoring malformed Demucs progress: %s", line.strip())
            _check_limits()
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
        watchdog_stop.set()
        reader.join(timeout=5)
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
    model.eval()
    # Move the model to the target device once, up front: apply_model() is
    # called per chunk, and a model left on CPU while the device is CUDA
    # would pay a transfer (or silently run on CPU) on every chunk.
    model.to(device)
    if model.samplerate != AUDIO_SAMPLE_RATE or model.audio_channels != 2:
        raise RuntimeError(
            "Demucs model must support stereo audio at 44.1 kHz."
        )
    if "vocals" not in model.sources:
        raise RuntimeError("The Demucs model does not provide a vocals stem.")

    # One physical read of the stereo WAV: the stats pass and the chunk pass
    # used to re-read the whole file from disk. A read-only memmap serves the
    # second pass from the OS page cache instead, and both passes work on
    # zero-copy views of the same mapping.
    mapped = _memmap_stereo_wav(source)
    if mapped is not None:
        frame_count, mean, std = _audio_statistics_from_array(mapped)
        audio_chunks = _audio_chunks_from_array(mapped)
    else:
        frame_count, mean, std = _audio_statistics(source)
        audio_chunks = _audio_chunks(source)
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
            for index, audio in enumerate(audio_chunks, start=1):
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


def _wav_data_offset(path: Path) -> tuple[int, int] | None:
    """Byte offset and size of the 'data' chunk in a WAV file, or None."""
    try:
        with open(path, "rb") as handle:
            header = handle.read(12)
            if len(header) < 12 or header[:4] != b"RIFF" or header[8:12] != b"WAVE":
                return None
            offset = 12
            while True:
                chunk_header = handle.read(8)
                if len(chunk_header) < 8:
                    return None
                chunk_id, chunk_size = struct.unpack("<4sI", chunk_header)
                if chunk_id == b"data":
                    return offset + 8, chunk_size
                # Chunks are word-aligned.
                skip = chunk_size + (chunk_size & 1)
                handle.seek(skip, 1)
                offset += 8 + skip
    except OSError:
        return None


def _memmap_stereo_wav(source: Path) -> np.ndarray | None:
    """Read-only int16 memmap of stereo 44.1 kHz PCM16 WAV data, or None.

    Returns None for any unusual layout so the caller falls back to the
    original streamed wave reads.
    """
    try:
        with wave.open(str(source), "rb") as audio_file:
            channels = audio_file.getnchannels()
            width = audio_file.getsampwidth()
            rate = audio_file.getframerate()
            frames = audio_file.getnframes()
        if channels != 2 or width != 2 or rate != AUDIO_SAMPLE_RATE or frames <= 0:
            return None
        found = _wav_data_offset(source)
        if found is None:
            return None
        data_offset, data_bytes = found
        if data_bytes < frames * channels * width:
            return None
        return np.memmap(
            source,
            dtype="<i2",
            mode="r",
            offset=data_offset,
            shape=(frames, channels),
        )
    except Exception:
        LOGGER.debug(
            "Could not memory-map stereo audio; falling back to streamed reads",
            exc_info=True,
        )
        return None


def _audio_statistics_from_array(samples: np.ndarray) -> tuple[int, float, float]:
    """Same mean/std math as _audio_statistics, over memmap block views."""
    total_frames = int(samples.shape[0])
    total = 0.0
    total_squares = 0.0
    chunk_frames = AUDIO_SAMPLE_RATE * SEPARATION_CHUNK_SECONDS
    for start in range(0, total_frames, chunk_frames):
        block = samples[start:start + chunk_frames].astype(np.float64) / 32768.0
        mono = block.mean(axis=1)
        total += float(mono.sum())
        total_squares += float(np.square(mono).sum())
    if total_frames == 0:
        raise RuntimeError("The extracted stereo audio is empty.")
    mean = total / total_frames
    variance = max(
        0.0,
        (total_squares - total * total / total_frames) / max(total_frames - 1, 1),
    )
    return total_frames, mean, variance**0.5


def _audio_chunks_from_array(samples: np.ndarray):
    import torch

    chunk_frames = AUDIO_SAMPLE_RATE * SEPARATION_CHUNK_SECONDS
    for start in range(0, samples.shape[0], chunk_frames):
        block = samples[start:start + chunk_frames]
        yield torch.from_numpy(block.astype(np.float32).T.copy() / 32768.0)


def _separate(
    source: Path, audio_folder: Path, model_cache: Path | None = None,
    progress_callback: Callable[[float, int, int], None] | None = None,
    preset: str = "balanced",
    project_id: str | None = None,
    device_state: dict[str, str] | None = None,
) -> Path:
    if project_id:
        with _WORKER_LOCK:
            _CANCELLED_WORKERS.discard(project_id)
    model_cache = model_cache or audio_folder.parent / "models" / "torch"
    model_cache.mkdir(parents=True, exist_ok=True)
    settings_device = str(db.get_settings().get("demucs_device") or "auto").strip().lower()
    requested = settings_device if settings_device in {"auto", "cpu", "cuda"} else os.getenv(
        "KHMERDUB_DEMUCS_DEVICE", "auto"
    ).strip().lower()
    # Balanced uses a smaller apply_model overlap (0.1 vs 0.25): the extra
    # overlapped segment work mostly guards chunk edges, and 0.1 keeps that
    # while cutting ~15% of the model passes. Quality keeps 0.25 + 1 shift.
    os.environ["KHMERDUB_DEMUCS_OVERLAP"] = "0.25" if preset == "quality" else "0.1"
    os.environ["KHMERDUB_DEMUCS_SHIFTS"] = "1" if preset == "quality" else "0"
    cuda_available = _cuda_available()
    if requested == "cuda" and not cuda_available:
        raise RuntimeError(
            "បានជ្រើស CUDA សម្រាប់ការបំបែកសំឡេង ប៉ុន្តែ CUDA មិនអាចប្រើបានទេ។ "
            "សូមដំឡើង backend/requirements-gpu.txt ឬជ្រើស 'auto'/'cpu' ក្នុង Settings។"
        )
    if requested == "cpu":
        attempts = [("cpu", False)]
    elif cuda_available:
        attempts = [("cuda", False), ("cuda", True), ("cpu", False)]
    else:
        LOGGER.warning(
            "CUDA is unavailable; Demucs is using CPU (auto fallback). "
            "Install backend/requirements-gpu.txt for GPU separation."
        )
        attempts = [("cpu", False)]
    if device_state is not None:
        device_state["device"] = "CUDA" if cuda_available and requested != "cpu" else "CPU"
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
                # Log which device actually produced the stem: on CUDA-capable
                # machines the first attempt is cuda (with a cuDNN-disabled
                # retry), otherwise cpu. This line is the record of what ran.
                LOGGER.info(
                    "Dialogue separation succeeded on device=%s (attempt %d/%d)",
                    device,
                    index + 1,
                    len(attempts),
                )
                if device_state is not None:
                    device_state["device"] = "CUDA" if device == "cuda" else "CPU"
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
    # P7: light separation / fast draft (Settings) behave like the fast
    # preset: skip Demucs and keep an FFmpeg stereo extract. The ".preset"
    # marker records the path so a later balanced run re-separates.
    settings = db.get_settings()
    if settings.get("light_separation") or settings.get("fast_draft"):
        preset = "fast"
    # P7: video-hash cache — reuse already-separated stems for this video.
    try:
        from pipeline.base import cache_lookup, cache_put, video_hash

        vhash = video_hash(source)
        cached = cache_lookup(vhash, "background.wav")
        if cached is not None and cached != background:
            import shutil

            shutil.copyfile(cached, background)
            background.with_suffix(".preset").write_text(preset, encoding="utf-8")
            LOGGER.info("Separate: cache hit for video %s (background.wav)", vhash)
            await report(100, device="cache")
            return
    except Exception:
        LOGGER.debug("Separate cache lookup failed; proceeding", exc_info=True)
    if background.is_file() and background.stat().st_size > 44:
        duration = await asyncio.to_thread(media.clip_duration, background)
        preset_file = background.with_suffix(".preset")
        cached_preset = preset_file.read_text(encoding="utf-8").strip() if preset_file.exists() else "balanced"
        if duration and duration > 0 and cached_preset == preset:
            await report(100)
            return

    if preset == "fast":
        # Fast bypass: skip Demucs entirely and keep an export-compatible
        # full-length background WAV using FFmpeg stereo extraction only.
        # This is the intended path when Demucs is unavailable, too slow on
        # CPU, or the user chose speed over separation. Trade-off: the
        # original dialogue stays in the background stem, so the dubbed mix
        # may include it. The ".preset" marker records that this file came
        # from the fast path so a later balanced/quality run re-separates.
        LOGGER.info(
            "Dialogue separation bypassed (speed_preset=fast): using FFmpeg stereo extract, no Demucs"
        )
        temporary = background.with_name("background.fast.tmp.wav")
        await report(3)
        await asyncio.to_thread(media.extract_stereo_audio, source, temporary)
        await report(50)
        os.replace(temporary, background)
        background.with_suffix(".preset").write_text("fast", encoding="utf-8")
        await report(100)
        return

    await report(1)
    model_cache = project_dir(project["id"]).parents[1] / "models" / "torch"
    loop = asyncio.get_running_loop()
    device_state: dict[str, str] = {}

    def progress(pct: float, done: int, total: int) -> None:
        future = asyncio.run_coroutine_threadsafe(
            report(
                max(1, min(99, pct)),
                items_done=done,
                items_total=total,
                substage="demucs_chunk",
                device=device_state.get("device"),
            ),
            loop,
        )
        # Wait so updates remain ordered and are persisted at the stage reporter's throttle.
        future.result()

    await asyncio.to_thread(
        _separate, source, folder, model_cache, progress, preset, project["id"], device_state
    )
    background.with_suffix(".preset").write_text(preset, encoding="utf-8")
    # P7: cache the produced stem for the next run of the same video.
    try:
        from pipeline.base import cache_put, video_hash

        cache_put(video_hash(source), "background.wav", background)
    except Exception:
        LOGGER.debug("Separate cache store failed", exc_info=True)
    await report(100, device=device_state.get("device"))
