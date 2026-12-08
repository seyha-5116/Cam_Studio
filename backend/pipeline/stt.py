"""Stage 2 - chunked speech recognition with resume support."""
from __future__ import annotations

import asyncio
import json
import logging
import re
import subprocess
from pathlib import Path

import config
import db
from pipeline.base import Reporter, build_timeline, project_dir
from pipeline.chunker import merge_chunk_segments, plan_chunks
from providers import media, stt as stt_provider

LOGGER = logging.getLogger(__name__)

CJK_RE = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]")
ALNUM_RE = re.compile(r"[A-Za-z0-9]")
MUSIC_MARKERS = ("♪", "♫", "[music]", "[applause]", "[laughter]", "音乐", "音乐声")

# Delay before retrying a failed chunk, and the markers (mirroring
# providers/stt.py:_cuda_runtime_error) that identify a CUDA failure worth
# one extra retry on CPU.
_STT_RETRY_DELAY_SECONDS = 5
_CUDA_ERROR_MARKERS = ("cuda", "cublas", "cudnn", "cuda driver", "cuda runtime")


def _looks_like_cuda_error(exc: BaseException) -> bool:
    """True when an exception looks like a CUDA/cuDNN failure."""
    message = str(exc).lower()
    return any(marker in message for marker in _CUDA_ERROR_MARKERS)


def settings_chunk_seconds() -> int:
    """STT chunk length from Settings, clamped to 5-10 minutes (P7)."""
    try:
        seconds = int(db.get_settings().get("chunk_seconds") or config.CHUNK_SECONDS)
    except (TypeError, ValueError):
        seconds = config.CHUNK_SECONDS
    return max(300, min(600, seconds))


def classify_non_dialogue(
    text: str,
    start: float,
    end: float,
    *,
    language: str = "zh",
    repeat_count: int = 1,
) -> str | None:
    """Return a reason when a Whisper segment is not spoken dialogue."""
    clean = (text or "").strip()
    if not clean:
        return "empty"
    lowered = clean.lower()
    if any(marker in lowered for marker in MUSIC_MARKERS):
        return "music"
    if (float(end) - float(start)) < 0.55 and len(clean) <= 3:
        return "too_short"
    source_lang = (language or "zh").lower()
    if source_lang in {"zh", "yue", "cmn", "auto", ""}:
        if not CJK_RE.search(clean) and not ALNUM_RE.search(clean):
            return "no_speech"
    if repeat_count >= 3 and len(clean) < 20:
        return "repeated"
    return None



def _slice(ffmpeg: str, src: Path, dst: Path, start: float, duration: float) -> None:
    """Fallback chunk slicer, used only when providers.stt has no transcribe_window.

    This is the pre-fast-package behaviour (_slice + transcribe). It exists so
    a partial install (fast pipeline/stt.py copied, old providers/stt.py kept)
    degrades to the slower path instead of failing the whole STT stage with
    "module 'providers.stt' has no attribute 'transcribe_window'".
    """
    dst.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [ffmpeg, "-y", "-ss", str(start), "-t", str(duration), "-i", str(src), "-c", "copy", str(dst)],
        capture_output=True,
        timeout=600,
    )


def chunks_in_range(chunks: list[dict], limit: float) -> list[dict]:
    """Keep only chunks that start inside the requested test range."""
    if limit <= 0:
        return chunks
    return [chunk for chunk in chunks if float(chunk.get("start") or 0) < limit]


def _apply_test_range(project: dict, segments: list[dict]) -> list[dict]:
    limit = float(project.get("test_seconds") or 0)
    if limit <= 0:
        return segments
    return [s for s in segments if float(s.get("end") or 0) <= limit]


async def _demo(project: dict, report: Reporter) -> None:
    segments, duration = build_timeline()
    segments = _apply_test_range(project, segments)
    db.update_project(project["id"], duration=round(duration, 3), speech_duration=round(duration, 3))
    with db.connect() as conn:
        conn.execute("DELETE FROM segments WHERE project_id = ?", (project["id"],))
    db.insert_segments(
        project["id"],
        [
            {
                "idx": s["idx"],
                "start": s["start"],
                "end": s["end"],
                "text_zh": s["text_zh"],
                "text_km_draft": "",
                "text_km_final": "",
                "speaker_id": None,
            }
            for s in segments
        ],
    )
    await report(100)


async def run(project: dict, report: Reporter) -> None:
    pid = project["id"]
    folder = project_dir(pid)

    if config.DEMO_ENABLED and project.get("source_type") == "demo":
        await _demo(project, report)
        return

    status = stt_provider.import_status()
    if not status.get("ok"):
        raise RuntimeError(
            "មិនអាចបកប្រែសំឡេងបានទេ៖ faster-whisper មិនទាន់ដំឡើង។ "
            "សូមដំឡើង `pip install faster-whisper` ឬកំណត់ DEMO=1 សម្រាប់ទិន្នន័យសាកល្បង។"
        )

    duration = float(project.get("duration") or 0)
    if duration <= 0:
        raise RuntimeError("រយៈពេលវីដេអូមិនត្រឹមត្រូវ។")

    chunks = db.get_chunks(pid)
    if not chunks:
        # P7: chunk length comes from Settings (5-10 min segments, small
        # overlap) instead of the hardcoded config default.
        chunks = plan_chunks(
            duration,
            chunk_seconds=int(settings_chunk_seconds()),
            overlap=float(db.get_settings().get("chunk_overlap") or config.CHUNK_OVERLAP),
        )
        db.set_chunks(pid, chunks)
    limit = float(project.get("test_seconds") or 0)
    if limit > 0:
        # Only transcribe chunks inside the test range; the continue run picks
        # up the remaining chunks without redoing these.
        chunks = chunks_in_range(chunks, limit)

    full_audio = folder / "audio" / "full.wav"
    if not full_audio.is_file() or full_audio.stat().st_size <= 44:
        full_audio.unlink(missing_ok=True)
        source = _source(project)
        if not source:
            raise RuntimeError("រកមិនឃើញឯកសារវីដេអូដើម។")
        if not await asyncio.to_thread(media.extract_audio, source, full_audio, 16000):
            raise RuntimeError("មិនអាចទាញសំឡេងចេញពីវីដេអូបានទេ។")

    chunk_dir = folder / "chunks"
    chunk_dir.mkdir(parents=True, exist_ok=True)
    language = project.get("language") or "zh"
    settings = db.get_settings()
    # P7 fast draft: when no explicit Whisper size is set, a fast draft run
    # uses the tiny model for a quick first pass (the user can re-run at
    # higher quality afterwards; the choice is stored, never silent).
    stt_size = settings.get("stt_model")
    if settings.get("fast_draft") and not stt_size:
        stt_size = "tiny"
    total = len(chunks)
    done = 0

    # Warm the (cached) Whisper model once, outside any chunk timeout, so the
    # first chunk does not pay the model load inside its STT_TIMEOUT window.
    # get_model() caches by size/device/compute; later chunks reuse it.
    await asyncio.to_thread(
        stt_provider.get_model,
        stt_size,
        settings.get("stt_device"),
        settings.get("stt_compute"),
    )

    # Transcribe pending chunks with bounded parallelism (2 concurrent).
    # The old per-chunk threading progress callback assumed a single
    # in-flight chunk, so progress now advances per completed chunk.
    pending: list[dict] = []
    for chunk in chunks:
        idx = chunk["idx"]
        out_json = chunk_dir / f"chunk_{idx:04d}.json"
        if chunk.get("stt_status") == "done" and out_json.exists():
            try:
                cached_rows = json.loads(out_json.read_text(encoding="utf-8"))
                if isinstance(cached_rows, list):
                    done += 1
                    await report(
                        done / total * 100,
                        items_done=done,
                        items_total=total,
                        substage="stt_chunk",
                    )
                    continue
            except (OSError, json.JSONDecodeError):
                # A prior interrupted write must not poison every resume.
                pass
            db.update_chunk(pid, idx, status="pending", stt_status="pending", error=None)
        pending.append(chunk)

    semaphore = asyncio.Semaphore(2)
    progress_lock = asyncio.Lock()

    async def _transcribe_chunk(chunk: dict) -> None:
        nonlocal done
        idx = chunk["idx"]
        out_json = chunk_dir / f"chunk_{idx:04d}.json"

        async def _attempt(device: str | None = None, compute: str | None = None):
            """One transcription attempt; device/compute override the settings.

            Raises TimeoutError / Exception on failure; the caller retries.
            """
            # Fast path: decode the window straight from full.wav, no
            # per-chunk WAV file, no slice + second-decode round-trip.
            # Fallback: if providers/stt.py is the older copy without
            # transcribe_window (partial install), slice the chunk and
            # use transcribe() instead of failing the whole stage.
            if hasattr(stt_provider, "transcribe_window"):
                rows = await asyncio.wait_for(
                    asyncio.to_thread(
                        stt_provider.transcribe_window,
                        full_audio,
                        start=float(chunk["start"]),
                        duration=float(chunk["end"]) - float(chunk["start"]),
                        language=language,
                        size=stt_size,
                        device=device if device is not None else settings.get("stt_device"),
                        compute=compute if compute is not None else settings.get("stt_compute"),
                    ),
                    timeout=config.STT_TIMEOUT_SECONDS,
                )
                return rows, "full.wav"
            audio_path = chunk_dir / f"chunk_{idx:04d}.wav"
            if not audio_path.exists():
                _slice(media.ensure_ffmpeg(), full_audio, audio_path, float(chunk["start"]), float(chunk["end"]) - float(chunk["start"]))
            rows = await asyncio.wait_for(
                asyncio.to_thread(
                    stt_provider.transcribe,
                    audio_path,
                    language=language,
                    size=stt_size,
                    device=device if device is not None else settings.get("stt_device"),
                    compute=compute if compute is not None else settings.get("stt_compute"),
                ),
                timeout=config.STT_TIMEOUT_SECONDS,
            )
            return rows, audio_path.name

        failure: Exception | None = None
        rows: list | None = None
        audio_name = "full.wav"
        async with semaphore:
            db.update_chunk(pid, idx, status="running", stt_status="running", error=None)
            try:
                rows, audio_name = await _attempt()
            except asyncio.TimeoutError as exc:
                # A timeout (slow chunk, transient stall) gets one retry
                # after a short delay before the chunk is marked failed.
                LOGGER.warning(
                    "STT chunk %d timed out after %ss; retrying once",
                    idx + 1,
                    config.STT_TIMEOUT_SECONDS,
                )
                await asyncio.sleep(_STT_RETRY_DELAY_SECONDS)
                try:
                    rows, audio_name = await _attempt()
                except Exception as exc2:  # noqa: BLE001 - retried once already
                    failure = exc2
            except Exception as exc:
                if _looks_like_cuda_error(exc) and (settings.get("stt_device") or "auto") != "cpu":
                    # Mirror providers/stt.py:_transcribe: a CUDA failure
                    # gets one retry on CPU (int8), which also covers the
                    # case where the provider only falls back for
                    # device="auto" but the settings asked for "cuda".
                    LOGGER.warning(
                        "STT chunk %d hit a CUDA error; retrying once on CPU: %s",
                        idx + 1,
                        exc,
                    )
                    await asyncio.sleep(_STT_RETRY_DELAY_SECONDS)
                    try:
                        rows, audio_name = await _attempt(device="cpu", compute="int8")
                    except Exception as exc2:  # noqa: BLE001 - CPU retry exhausted
                        failure = exc2
                else:
                    LOGGER.warning(
                        "STT chunk %d failed; retrying once after %ss: %s",
                        idx + 1,
                        _STT_RETRY_DELAY_SECONDS,
                        exc,
                    )
                    await asyncio.sleep(_STT_RETRY_DELAY_SECONDS)
                    try:
                        rows, audio_name = await _attempt()
                    except Exception as exc2:  # noqa: BLE001 - retried once already
                        failure = exc2
            if failure is not None:
                # Only mark the chunk "error" after retries are exhausted.
                # The chunk stays failed for resume, but the stage continues
                # with the chunks that did transcribe (skip-and-flag, like
                # TTS); a missing chunk JSON is simply skipped at merge.
                db.update_chunk(pid, idx, status="error", stt_status="error", error=str(failure))
                LOGGER.warning(
                    "STT chunk %d failed after retries; flagged error and continuing: %s",
                    idx + 1,
                    failure,
                )
            else:
                assert rows is not None
                temporary_json = out_json.with_suffix(".json.tmp")
                temporary_json.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
                temporary_json.replace(out_json)
                db.update_chunk(pid, idx, status="done", stt_status="done", audio_path=audio_name)
        async with progress_lock:
            done += 1
            await report(
                done / total * 100,
                items_done=done,
                items_total=total,
                substage="stt_chunk",
            )

    # _transcribe_chunk no longer raises for a bad chunk: after its retries
    # it flags that chunk "error" and the stage continues with the rest, so
    # gather() failing the whole stage on the first bad chunk is gone.
    # Already-finished chunks stay cached for resume.
    await asyncio.gather(*(_transcribe_chunk(chunk) for chunk in pending))

    per_chunk: list[tuple[dict, list[dict]]] = []
    for chunk in chunks:
        path = chunk_dir / f"chunk_{chunk['idx']:04d}.json"
        if not path.exists():
            continue
        rows = json.loads(path.read_text(encoding="utf-8"))
        per_chunk.append((chunk, rows))

    merged = merge_chunk_segments(
        per_chunk, overlap=config.CHUNK_OVERLAP, duration=duration
    )
    merged = _apply_test_range(project, merged)
    if not merged:
        raise RuntimeError(
            "រកមិនឃើញសំឡេងនិយាយក្នុងវីដេអូនេះទេ។ សូមពិនិត្យឯកសារ ឬភាសាប្រភព។"
        )

    repeat_counts: dict[str, int] = {}
    for row in merged:
        key = "".join(row["text"].split()).lower()
        repeat_counts[key] = repeat_counts.get(key, 0) + 1

    prepared = []
    for row in merged:
        key = "".join(row["text"].split()).lower()
        reason = classify_non_dialogue(
            row["text"],
            row["start"],
            row["end"],
            language=language,
            repeat_count=repeat_counts.get(key, 1),
        )
        prepared.append(
            {
                "idx": row["idx"],
                "start": row["start"],
                "end": row["end"],
                "text_zh": row["text"],
                "text_km_draft": "",
                "text_km_final": "",
                "speaker_id": None,
                "non_dialogue": 1 if reason else 0,
                "dialogue_reason": reason,
            }
        )

    with db.connect() as conn:
        conn.execute("DELETE FROM segments WHERE project_id = ?", (pid,))
    db.insert_segments(pid, prepared)
    # P5: counts are persisted the moment STT produces segments, so the
    # API returns real numbers (never null/"—") from here on.
    try:
        db.refresh_project_counts(pid)
    except Exception:
        LOGGER.warning("Could not refresh project counts for %s", pid, exc_info=True)
    # P7: cache the merged STT result under the video hash so a re-run of
    # the same video can skip transcription entirely (checked by callers
    # that re-enter this stage; per-chunk JSONs already cover resume).
    try:
        from pipeline.base import cache_meta_put, cache_put, video_hash

        source = _source(project)
        if source is not None:
            vhash = video_hash(source)
            cache_path = chunk_dir / "merged_stt.json"
            cache_path.write_text(json.dumps(merged, ensure_ascii=False), encoding="utf-8")
            cache_put(vhash, "stt_segments.json", cache_path)
            cache_meta_put(vhash, stt_segments=len(merged), stt_model=str(stt_size))
    except Exception:
        LOGGER.debug("STT cache store failed", exc_info=True)
    db.clear_flags(pid)
    for row in prepared:
        if row["non_dialogue"]:
            with db.connect() as conn:
                found = conn.execute(
                    "SELECT id FROM segments WHERE project_id = ? AND idx = ?",
                    (pid, row["idx"]),
                ).fetchone()
            if found:
                db.add_flag(int(found["id"]), pid, "non_dialogue", row["dialogue_reason"] or "")
    db.update_project(pid, speech_duration=round(sum(s["end"] - s["start"] for s in merged), 3))
    await report(100)


def _source(project: dict) -> Path | None:
    folder = project_dir(project["id"])
    rel = project.get("source_path")
    if rel:
        candidate = folder / rel
        if candidate.exists():
            return candidate
    candidates = sorted(
        (
            path
            for path in folder.glob("source.*")
            if path.is_file() and not path.name.endswith((".part", ".ytdl"))
        ),
        key=lambda p: p.stat().st_size,
        reverse=True,
    )
    return candidates[0] if candidates else None
