"""Stage 2 - chunked speech recognition with resume support."""
from __future__ import annotations

import asyncio
import json
import re
import subprocess
from pathlib import Path

import config
import db
from pipeline.base import Reporter, build_timeline, project_dir
from pipeline.chunker import merge_chunk_segments, plan_chunks
from providers import media, stt as stt_provider

CJK_RE = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]")
ALNUM_RE = re.compile(r"[A-Za-z0-9]")
MUSIC_MARKERS = ("♪", "♫", "[music]", "[applause]", "[laughter]", "音乐", "音乐声")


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
        chunks = plan_chunks(duration)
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
    total = len(chunks)
    done = 0

    # Warm the (cached) Whisper model once, outside any chunk timeout, so the
    # first chunk does not pay the model load inside its STT_TIMEOUT window.
    # get_model() caches by size/device/compute; later chunks reuse it.
    await asyncio.to_thread(
        stt_provider.get_model,
        settings.get("stt_model"),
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
        async with semaphore:
            db.update_chunk(pid, idx, status="running", stt_status="running", error=None)
            try:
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
                            size=settings.get("stt_model"),
                            device=settings.get("stt_device"),
                            compute=settings.get("stt_compute"),
                        ),
                        timeout=config.STT_TIMEOUT_SECONDS,
                    )
                    audio_name = "full.wav"
                else:
                    audio_path = chunk_dir / f"chunk_{idx:04d}.wav"
                    if not audio_path.exists():
                        _slice(media.ensure_ffmpeg(), full_audio, audio_path, float(chunk["start"]), float(chunk["end"]) - float(chunk["start"]))
                    rows = await asyncio.wait_for(
                        asyncio.to_thread(
                            stt_provider.transcribe,
                            audio_path,
                            language=language,
                            size=settings.get("stt_model"),
                            device=settings.get("stt_device"),
                            compute=settings.get("stt_compute"),
                        ),
                        timeout=config.STT_TIMEOUT_SECONDS,
                    )
                    audio_name = audio_path.name
            except asyncio.TimeoutError as exc:
                db.update_chunk(pid, idx, status="error", stt_status="error", error="timeout")
                raise RuntimeError(f"ស្តាប់សំឡេងភាគ {idx + 1} បរាជ័យ: timeout លើស {config.STT_TIMEOUT_SECONDS} វិនាទី") from exc
            except Exception as exc:
                db.update_chunk(pid, idx, status="error", stt_status="error", error=str(exc))
                raise RuntimeError(f"ស្តាប់សំឡេងភាគ {idx + 1} បរាជ័យ: {exc}") from exc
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

    # gather() without return_exceptions: the first chunk failure fails the
    # stage (as before); already-finished chunks stay cached for resume.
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
