"""Stage 3 - identify speakers and assign dialogue to each voice."""
from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np

import db
from db import (
    clear_segment_flags_by_kind,
    get_segments,
    get_settings,
    get_speakers,
    insert_speakers,
    update_segment,
)
from pipeline.base import Reporter, project_dir
from pipeline.demo_data import SCRIPT, SPEAKER_TEMPLATES
from providers import media

LOGGER = logging.getLogger(__name__)
MODEL = "speechbrain/spkrec-ecapa-voxceleb"
SAMPLE_RATE = 16000
FRAME_SIZE = int(SAMPLE_RATE * 0.04)
PITCH_MIN_HZ = 70.0
PITCH_MAX_HZ = 350.0
MALE_MAX_HZ = 155.0
FEMALE_MIN_HZ = 180.0
MIN_UTTERANCE_SECONDS = 0.5
MAX_UTTERANCE_SECONDS = 3.0
CLUSTER_DISTANCE_THRESHOLD = 0.85
SINGLETON_SMOOTHING_MAX_SECONDS = 1.2
SINGLETON_SMOOTHING_MAX_GAP = 0.25
COLORS = ("#34d399", "#38bdf8", "#f472b6", "#fbbf24", "#a78bfa", "#fb7185")

# Flag kinds owned by diarization: when a segment's speaker changes, only
# these kinds may be cleared for that segment. Translation/verification
# flags (missing_translation, foreign_script, meaning, numbers, glossary),
# non_dialogue and tts_failed flags belong to other stages and are preserved.
# NOTE: no diarization flag kind is written anywhere in the codebase today,
# so in practice this clears nothing and every existing flag survives a
# speaker reassignment. If diarization ever writes its own flags, add the
# kind here so a reassignment clears exactly those.
DIARIZATION_FLAG_KINDS = frozenset({"speaker_changed", "speaker_reassigned"})


def available() -> bool:
    try:
        from sklearn.cluster import AgglomerativeClustering  # noqa: F401
        from speechbrain.inference.speaker import EncoderClassifier  # noqa: F401

        return True
    except Exception:
        return False


def _load_encoder(cache_dir: Path, device: str):
    from speechbrain.inference.speaker import EncoderClassifier
    from speechbrain.utils.fetching import FetchConfig, LocalStrategy

    return EncoderClassifier.from_hparams(
        source=MODEL,
        savedir=str(cache_dir),
        run_opts={"device": device},
        fetch_config=FetchConfig(token=False),
        local_strategy=LocalStrategy.COPY_SKIP_CACHE,
    )


def _read_mono_audio(path: Path) -> tuple[np.ndarray, int]:
    with wave.open(str(path), "rb") as audio_file:
        channels = audio_file.getnchannels()
        width = audio_file.getsampwidth()
        sample_rate = audio_file.getframerate()
        if channels != 1 or width != 2 or sample_rate != SAMPLE_RATE:
            raise RuntimeError("Diarization audio must be mono 16 kHz PCM16.")
        raw = audio_file.readframes(audio_file.getnframes())
    samples = np.frombuffer(raw, dtype="<i2").astype(np.float32)
    if not samples.size:
        raise RuntimeError("The extracted diarization audio is empty.")
    samples /= 32768.0
    return samples, sample_rate


def _speech_windows(
    segments: list[dict], samples: np.ndarray, sample_rate: int
) -> list[tuple[dict, np.ndarray]]:
    windows = []
    for segment in segments:
        if segment.get("non_dialogue"):
            continue
        text = segment.get("text_zh") or segment.get("text_original") or segment.get("text")
        if not str(text or "").strip():
            continue
        start, end = float(segment["start"]), float(segment["end"])
        duration = min(end - start, MAX_UTTERANCE_SECONDS)
        if duration < MIN_UTTERANCE_SECONDS:
            continue
        center = (start + end) / 2
        first = max(0, int((center - duration / 2) * sample_rate))
        last = min(len(samples), first + int(duration * sample_rate))
        audio = samples[first:last]
        if len(audio) >= int(MIN_UTTERANCE_SECONDS * sample_rate):
            windows.append((segment, audio))
    return windows


def _encode_windows(encoder, windows: list[tuple[dict, np.ndarray]]) -> np.ndarray:
    import torch

    embeddings = []
    batch_size = 24
    with torch.inference_mode():
        for offset in range(0, len(windows), batch_size):
            batch_windows = windows[offset : offset + batch_size]
            max_length = max(len(audio) for _, audio in batch_windows)
            waveform = torch.zeros(
                (len(batch_windows), max_length), dtype=torch.float32, device=encoder.device
            )
            lengths = torch.empty(
                len(batch_windows), dtype=torch.float32, device=encoder.device
            )
            for index, (_, audio) in enumerate(batch_windows):
                waveform[index, : len(audio)] = torch.from_numpy(audio).to(encoder.device)
                lengths[index] = len(audio) / max_length
            result = encoder.encode_batch(
                waveform, wav_lens=lengths, normalize=True
            )
            embeddings.extend(result.reshape(len(batch_windows), -1).cpu().numpy())
    return np.asarray(embeddings, dtype=np.float32)


def _encode_with_fallback(
    encoder,
    windows: list[tuple[dict, np.ndarray]],
    cache_dir: Path,
    device: str,
) -> np.ndarray:
    try:
        return _encode_windows(encoder, windows)
    except RuntimeError as exc:
        if not device.startswith("cuda") or "out of memory" not in str(exc).lower():
            raise
        import torch

        LOGGER.warning("Speaker embeddings ran out of CUDA memory; retrying on CPU")
        del encoder
        torch.cuda.empty_cache()
        cpu_encoder = _load_encoder(cache_dir, "cpu")
        return _encode_windows(cpu_encoder, windows)


def _run_diarize_worker(
    input_path: Path,
    output_path: Path,
    cache_dir: Path,
    device: str,
    *,
    disable_cudnn: bool = False,
) -> np.ndarray:
    """Run SpeechBrain embedding inference in a child process."""
    backend = Path(__file__).resolve().parents[1]
    env = os.environ.copy()
    env.setdefault("PYTHONIOENCODING", "utf-8")
    env["KHMERDUB_DIARIZE_CUDNN"] = "0" if disable_cudnn else "1"
    command = [
        sys.executable,
        "-m",
        "pipeline.diarize_worker",
        str(input_path),
        str(output_path),
        str(cache_dir),
        device,
    ]
    proc = subprocess.run(
        command,
        cwd=str(backend),
        env=env,
        capture_output=True,
        text=True,
        timeout=2 * 60 * 60,
        check=False,
    )
    if proc.returncode != 0:
        detail = "\n".join(
            part.strip() for part in (proc.stdout, proc.stderr) if part and part.strip()
        )
        raise RuntimeError(
            f"Diarization worker on {device} exited with code {proc.returncode}: {detail[-2000:]}"
        )
    if not output_path.is_file():
        raise RuntimeError("Diarization worker finished without writing embeddings.")
    with np.load(output_path, allow_pickle=False) as data:
        return np.asarray(data["embeddings"], dtype=np.float32)


def _encode_windows_isolated(
    windows: list[tuple[dict, np.ndarray]],
    cache_dir: Path,
    device: str,
    work_dir: Path | None = None,
) -> np.ndarray:
    """Encode windows in an isolated worker with cuDNN-disabled and CPU fallbacks."""
    if not windows:
        return np.empty((0, 0), dtype=np.float32)
    attempts = (
        [(device, False), (device, True), ("cpu", False)]
        if device.startswith("cuda")
        else [("cpu", False)]
    )
    lengths = np.asarray([len(audio) for _, audio in windows], dtype=np.int64)
    audio_concat = np.concatenate(
        [np.asarray(audio, dtype=np.float32) for _, audio in windows]
    )
    if work_dir is not None:
        work_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(
        prefix="diarize-worker-", dir=str(work_dir) if work_dir else None
    ) as temp_dir:
        work = Path(temp_dir)
        input_path = work / "windows.npz"
        np.savez(input_path, audio_concat=audio_concat, lengths=lengths)
        last_error: Exception | None = None
        for index, (attempt_device, disable_cudnn) in enumerate(attempts):
            output_path = work / f"embeddings-{index}.npz"
            try:
                return _run_diarize_worker(
                    input_path,
                    output_path,
                    cache_dir,
                    attempt_device,
                    disable_cudnn=disable_cudnn,
                )
            except Exception as exc:
                last_error = exc
                LOGGER.warning(
                    "Diarization worker attempt %d/%d on %s (cudnn=%s) failed: %s",
                    index + 1,
                    len(attempts),
                    attempt_device,
                    "off" if disable_cudnn else "on",
                    str(exc)[-1000:],
                )
        assert last_error is not None
        raise last_error


def _is_valid_mono16k(path: Path) -> bool:
    """True when path is a mono 16 kHz PCM16 WAV (ingest's full.wav)."""
    try:
        with wave.open(str(path), "rb") as audio_file:
            return (
                audio_file.getnchannels() == 1
                and audio_file.getsampwidth() == 2
                and audio_file.getframerate() == SAMPLE_RATE
                and audio_file.getnframes() > 0
            )
    except Exception:
        return False


def _window_key(segment: dict, audio: np.ndarray) -> str:
    """Cache key: segment time + hash of the exact window samples."""
    digest = hashlib.sha1(np.ascontiguousarray(audio).tobytes()).hexdigest()[:16]
    return f"{float(segment['start']):.3f}-{float(segment['end']):.3f}-{digest}"


def _encode_windows_cached(
    encoder, windows, cache_path: Path, cache_dir: Path, device: str
) -> np.ndarray:
    """Encode speech windows, reusing embeddings cached from a prior run.

    The cache lives in the project's audio folder (not the temp work dir)
    and is keyed by segment time + audio hash, so a re-run only embeds
    windows that actually changed. Set DIARIZE_EMBEDDING_CACHE=0 to
    disable it. Speaker assignment / clustering logic is untouched.
    """
    cached: dict[str, np.ndarray] = {}
    if os.getenv("DIARIZE_EMBEDDING_CACHE", "1") not in {"0", "false", "no"}:
        try:
            if cache_path.is_file():
                data = np.load(cache_path, allow_pickle=False)
                keys = [str(key) for key in data["keys"]]
                embeddings = data["embeddings"]
                cached = {
                    key: np.asarray(emb, dtype=np.float32)
                    for key, emb in zip(keys, embeddings)
                }
        except Exception:
            LOGGER.debug(
                "Ignoring unreadable diarization embedding cache", exc_info=True
            )
            cached = {}
    keys = [_window_key(segment, audio) for segment, audio in windows]
    missing = [i for i, key in enumerate(keys) if key not in cached]
    if missing:
        LOGGER.info(
            "Encoding %d of %d speaker windows (%d cached)",
            len(missing),
            len(windows),
            len(windows) - len(missing),
        )
        missing_windows = [windows[i] for i in missing]
        if encoder is None:
            fresh = _encode_windows_isolated(
                missing_windows, cache_dir, device, work_dir=cache_path.parent
            )
        else:
            fresh = _encode_with_fallback(encoder, missing_windows, cache_dir, device)
        for index, embedding in zip(missing, fresh):
            cached[keys[index]] = np.asarray(embedding, dtype=np.float32)
    embeddings = np.asarray([cached[key] for key in keys], dtype=np.float32)
    try:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(
            cache_path, keys=np.asarray(keys), embeddings=embeddings
        )
    except Exception:
        LOGGER.debug("Could not save diarization embedding cache", exc_info=True)
    return embeddings


def _embedding_tracks(
    windows: list[tuple[dict, np.ndarray]],
    embeddings: np.ndarray,
    sample_rate: int,
) -> dict[str, list[tuple[float, float]]]:
    if not len(windows):
        raise RuntimeError("Speaker matching found no clear spoken utterances.")

    vectors = embeddings / np.maximum(
        np.linalg.norm(embeddings, axis=1, keepdims=True), 1e-12
    )
    if len(vectors) == 1:
        cluster_ids = np.zeros(1, dtype=int)
    else:
        from sklearn.cluster import AgglomerativeClustering

        cluster_ids = AgglomerativeClustering(
            n_clusters=None,
            distance_threshold=CLUSTER_DISTANCE_THRESHOLD,
            metric="cosine",
            linkage="average",
        ).fit_predict(vectors)

    members: dict[int, list[int]] = {}
    for index, cluster_id in enumerate(cluster_ids):
        members.setdefault(int(cluster_id), []).append(index)

    tracks: dict[str, list[tuple[float, float]]] = {}
    for cluster_id, indices in members.items():
        pitch_groups: dict[str, list[int]] = {}
        for index in indices:
            pitch_groups.setdefault(_audio_gender(windows[index][1], sample_rate), []).append(
                index
            )
        mixed_gender = all(
            len(pitch_groups.get(gender, [])) >= 3 for gender in ("male", "female")
        )
        if not mixed_gender:
            groups = [(f"SPEAKER_{cluster_id:02d}", indices)]
        else:
            gender_groups = {
                gender: pitch_groups[gender] for gender in ("male", "female")
            }
            centroids = {}
            for gender, group_indices in gender_groups.items():
                centroid = vectors[group_indices].mean(axis=0)
                centroids[gender] = centroid / max(float(np.linalg.norm(centroid)), 1e-12)
            undecided = []
            for index in pitch_groups.get("unknown", []):
                similarities = {
                    gender: float(vectors[index] @ centroid)
                    for gender, centroid in centroids.items()
                }
                ranked = sorted(similarities.items(), key=lambda item: item[1], reverse=True)
                if ranked[0][1] >= 0.45 and ranked[0][1] - ranked[1][1] >= 0.05:
                    gender_groups[ranked[0][0]].append(index)
                else:
                    undecided.append(index)
            groups = [
                (f"SPEAKER_{cluster_id:02d}_{gender.upper()}", group_indices)
                for gender, group_indices in gender_groups.items()
            ]
            if undecided:
                groups.append((f"SPEAKER_{cluster_id:02d}_UNKNOWN", undecided))

        for label, group_indices in groups:
            for index in group_indices:
                segment = windows[index][0]
                start, end = float(segment["start"]), float(segment["end"])
                if end > start:
                    tracks.setdefault(label, []).append((start, end))
    return _merge_bracketed_singletons(tracks)


def _merge_bracketed_singletons(
    tracks: dict[str, list[tuple[float, float]]],
) -> dict[str, list[tuple[float, float]]]:
    merged = {label: list(intervals) for label, intervals in tracks.items()}
    for label, intervals in list(merged.items()):
        if len(intervals) != 1:
            continue
        start, end = intervals[0]
        if end - start > SINGLETON_SMOOTHING_MAX_SECONDS:
            continue
        neighboring = [
            (other_label, other_start, other_end)
            for other_label, other_intervals in merged.items()
            if other_label != label
            for other_start, other_end in other_intervals
        ]
        previous = [
            item for item in neighboring if item[2] <= start
        ]
        following = [
            item for item in neighboring if item[1] >= end
        ]
        if not previous or not following:
            continue
        previous = [max(previous, key=lambda item: item[2])]
        following = [min(following, key=lambda item: item[1])]
        previous_label, _, previous_end = previous[0]
        following_label, following_start, _ = following[0]
        if (
            previous_label == following_label
            and start - previous_end <= SINGLETON_SMOOTHING_MAX_GAP
            and following_start - end <= SINGLETON_SMOOTHING_MAX_GAP
        ):
            merged[previous_label].append((start, end))
            del merged[label]
    return merged


def _diarize_source(
    source: Path,
    work_dir: Path,
    cache_dir: Path,
    segments: list[dict],
) -> tuple[dict[str, list[tuple[float, float]]], np.ndarray, int]:
    # Ingest already extracted this exact audio as audio/full.wav (mono
    # 16 kHz PCM16). Reuse it instead of decoding the whole video again;
    # only fall back to a fresh extraction when it is missing or invalid.
    # work_dir is a temp dir inside the project folder, so its parent is
    # the project folder.
    ingest_wav = work_dir.parent / "audio" / "full.wav"
    if _is_valid_mono16k(ingest_wav):
        audio_path = ingest_wav
    else:
        audio_path = work_dir / "diarization.wav"
        if not media.extract_audio(source, audio_path, sample_rate=SAMPLE_RATE):
            raise RuntimeError("Could not extract audio for speaker diarization.")
    samples, sample_rate = _read_mono_audio(audio_path)
    try:
        windows = _speech_windows(segments, samples, sample_rate)
        if not windows:
            raise RuntimeError("No sufficiently long spoken utterances were found.")
        import torch

        device = "cuda:0" if torch.cuda.is_available() else "cpu"
        cache_path = work_dir.parent / "audio" / "diarize_embeddings.npz"
        embeddings = _encode_windows_cached(
            None, windows, cache_path, cache_dir, device
        )
        tracks = _embedding_tracks(windows, embeddings, sample_rate)
    except Exception as exc:
        LOGGER.exception("Local speaker matching failed")
        raise RuntimeError(
            "Local speaker matching failed. Check the backend log and ensure the "
            "public SpeechBrain model can be downloaded on first use."
        ) from exc
    if not tracks:
        raise RuntimeError("Speaker diarization did not detect any spoken voices.")
    return tracks, samples, sample_rate


def _pitch_hz(frame: np.ndarray, sample_rate: int) -> float | None:
    centered = frame - frame.mean()
    if float(np.sqrt(np.mean(centered * centered))) < 0.008:
        return None
    windowed = centered * np.hanning(len(centered))
    fft_size = 1 << (len(windowed) * 2 - 1).bit_length()
    spectrum = np.fft.rfft(windowed, n=fft_size)
    autocorrelation = np.fft.irfft(spectrum * spectrum.conjugate(), n=fft_size)
    max_lag = min(int(sample_rate / PITCH_MIN_HZ), len(autocorrelation) - 1)
    min_lag = max(1, int(sample_rate / PITCH_MAX_HZ))
    autocorrelation = autocorrelation[: max_lag + 1]
    if autocorrelation[0] <= 0:
        return None
    autocorrelation /= autocorrelation[0]
    lag = int(np.argmax(autocorrelation[min_lag : max_lag + 1])) + min_lag
    if autocorrelation[lag] < 0.3:
        return None
    return sample_rate / lag


def _gender_from_pitches(pitches: list[float]) -> str:
    if len(pitches) < 8:
        return "unknown"
    median_pitch = float(np.median(pitches))
    if median_pitch <= MALE_MAX_HZ:
        return "male"
    if median_pitch >= FEMALE_MIN_HZ:
        return "female"
    return "unknown"


def _audio_gender(audio: np.ndarray, sample_rate: int) -> str:
    hop = FRAME_SIZE // 2
    pitches = []
    for offset in range(0, len(audio) - FRAME_SIZE + 1, hop):
        pitch = _pitch_hz(audio[offset : offset + FRAME_SIZE], sample_rate)
        if pitch is not None:
            pitches.append(pitch)
    return _gender_from_pitches(pitches)


def _speaker_gender(
    samples: np.ndarray,
    sample_rate: int,
    intervals: list[tuple[float, float]],
) -> str:
    frame_offsets = []
    hop = FRAME_SIZE // 2
    for start, end in intervals:
        first = max(0, int(start * sample_rate))
        last = min(len(samples) - FRAME_SIZE, int(end * sample_rate) - FRAME_SIZE)
        if last < first:
            continue
        frame_offsets.extend(range(first, last + 1, hop))
    if len(frame_offsets) > 300:
        selected = np.linspace(0, len(frame_offsets) - 1, 300, dtype=int)
        frame_offsets = [frame_offsets[index] for index in selected]
    pitches = [
        pitch
        for offset in frame_offsets
        if (pitch := _pitch_hz(samples[offset : offset + FRAME_SIZE], sample_rate))
        is not None
    ]
    return _gender_from_pitches(pitches)


def _label_for_segment(
    segment: dict, tracks: dict[str, list[tuple[float, float]]]
) -> str | None:
    start, end = float(segment["start"]), float(segment["end"])
    overlaps = {
        label: sum(
            max(0.0, min(end, track_end) - max(start, track_start))
            for track_start, track_end in intervals
        )
        for label, intervals in tracks.items()
    }
    if not overlaps:
        return None
    label = max(overlaps, key=overlaps.get)
    if overlaps[label] > 0:
        return label
    distances = {
        candidate: min(
            max(track_start - end, start - track_end, 0.0)
            for track_start, track_end in intervals
        )
        for candidate, intervals in tracks.items()
    }
    nearest = min(distances, key=distances.get)
    return nearest if distances[nearest] <= 0.75 else None


def _persist_assignments(
    project_id: str,
    segments: list[dict],
    tracks: dict[str, list[tuple[float, float]]],
    samples: np.ndarray,
    sample_rate: int,
) -> None:
    ordered_labels = sorted(
        tracks, key=lambda label: min(start for start, _ in tracks[label])
    )
    settings = get_settings()
    old_speakers = {speaker["id"]: speaker for speaker in get_speakers(project_id)}
    overlaps: dict[tuple[str, str], float] = {}
    for segment in segments:
        old_id = segment.get("speaker_id")
        if segment.get("non_dialogue") or old_id not in old_speakers:
            continue
        start, end = float(segment["start"]), float(segment["end"])
        for label, intervals in tracks.items():
            duration = sum(
                max(0.0, min(end, track_end) - max(start, track_start))
                for track_start, track_end in intervals
            )
            if duration > 0:
                key = (label, old_id)
                overlaps[key] = overlaps.get(key, 0.0) + duration

    label_to_id: dict[str, str] = {}
    used_ids: set[str] = set()
    for (label, speaker_id), _ in sorted(
        overlaps.items(), key=lambda item: item[1], reverse=True
    ):
        if label not in label_to_id and speaker_id not in used_ids:
            label_to_id[label] = speaker_id
            used_ids.add(speaker_id)

    prefix = f"spk_{project_id}_"
    existing_numbers = [
        int(speaker_id[len(prefix) :])
        for speaker_id in old_speakers
        if speaker_id.startswith(prefix) and speaker_id[len(prefix) :].isdigit()
    ]
    next_number = max(existing_numbers, default=0) + 1
    speakers = []
    for index, label in enumerate(ordered_labels):
        if label not in label_to_id:
            while f"{prefix}{next_number}" in used_ids:
                next_number += 1
            label_to_id[label] = f"{prefix}{next_number}"
            used_ids.add(label_to_id[label])
            next_number += 1
        speaker_id = label_to_id[label]
        old_speaker = old_speakers.get(speaker_id, {})
        gender = old_speaker.get("gender")
        if gender not in {"female", "male"}:
            gender = _speaker_gender(samples, sample_rate, tracks[label])
        voice = old_speaker.get("voice") if old_speaker.get("gender") == gender else None
        if not voice:
            voice = (
                settings.get("tts_voice_female", "km-KH-SreymomNeural")
                if gender == "female"
                else settings.get("tts_voice_male", "km-KH-PisethNeural")
            )
        old_label = old_speaker.get("label")
        suffix = speaker_id.rsplit("_", 1)[-1]
        display_label = old_label or f"តួអង្គ {suffix}"
        speakers.append(
            {
                "id": speaker_id,
                "label": display_label,
                "gender": gender,
                "age_group": "adult",
                "preset": "adult",
                "voice": voice,
                "color": COLORS[index % len(COLORS)],
                "order_idx": index,
            }
        )
        label_to_id[label] = speaker_id

    changed_speakers = {
        speaker["id"]
        for speaker in speakers
        if speaker["id"] not in old_speakers
        or old_speakers[speaker["id"]].get("gender") != speaker["gender"]
        or old_speakers[speaker["id"]].get("voice") != speaker["voice"]
    }
    insert_speakers(project_id, speakers)
    current_ids = set(label_to_id.values())
    updates = []
    for segment in segments:
        label = (
            _label_for_segment(segment, tracks)
            if not segment.get("non_dialogue")
            else None
        )
        new_id = label_to_id.get(label) if label else None
        if segment.get("speaker_id") != new_id or new_id in changed_speakers:
            updates.append((segment["id"], new_id))
    stale_ids = set(old_speakers) - current_ids
    # Only clear the flag kinds this stage owns. The old code deleted every
    # flag on a reassigned segment (DELETE FROM segment_flags WHERE
    # segment_id = ?), which also wiped translation and TTS flags.
    for segment_id, _ in updates:
        clear_segment_flags_by_kind(segment_id, DIARIZATION_FLAG_KINDS)
    with db.connect() as conn:
        conn.executemany(
            """UPDATE segments
               SET speaker_id = ?, tts_path = NULL, tts_duration = NULL,
                   tts_status = 'pending'
               WHERE id = ?""",
            [(speaker_id, segment_id) for segment_id, speaker_id in updates],
        )
        if stale_ids:
            conn.executemany(
                "DELETE FROM speakers WHERE project_id = ? AND id = ?",
                [(project_id, speaker_id) for speaker_id in stale_ids],
            )


async def run(project: dict, report: Reporter) -> None:
    pid = project["id"]
    segments = get_segments(pid)
    if not segments:
        await report(100)
        return

    import config

    if config.DEMO_ENABLED and project.get("source_type") == "demo":
        used: list[str] = []
        for line in SCRIPT:
            if line["spk"] not in used:
                used.append(line["spk"])
        speakers = []
        mapping: dict[str, str] = {}
        for i, key in enumerate(used):
            template = SPEAKER_TEMPLATES[key]
            speaker_id = f"spk_{pid}_{key}"
            mapping[key] = speaker_id
            speakers.append(
                {
                    "id": speaker_id,
                    "label": template["label"],
                    "gender": template["gender"],
                    "age_group": template["age_group"],
                    "preset": template["preset"],
                    "voice": template["voice"],
                    "color": template["color"],
                    "order_idx": i,
                }
            )
        insert_speakers(pid, speakers)
        for i, seg in enumerate(segments):
            key = SCRIPT[i]["spk"] if i < len(SCRIPT) else used[0]
            update_segment(seg["id"], speaker_id=mapping.get(key))
        await report(100)
        return

    if not available():
        raise RuntimeError(
            "Automatic speaker matching needs SpeechBrain and scikit-learn. Install "
            "the backend requirements before continuing; the app will not assign "
            "every line to one fallback voice."
        )
    source_path = project.get("source_path")
    source = project_dir(pid) / source_path if source_path else None
    if not source or not source.is_file():
        raise RuntimeError("The source video is missing; cannot identify its speakers.")

    await report(5, substage="embed")
    with tempfile.TemporaryDirectory(
        prefix="diarize-", dir=str(project_dir(pid))
    ) as temporary:
        tracks, samples, sample_rate = await asyncio.to_thread(
            _diarize_source,
            source,
            Path(temporary),
            project_dir(pid).parents[1] / "models" / "torch" / "speechbrain",
            segments,
        )
        await report(60, substage="cluster")
        await asyncio.to_thread(
            _persist_assignments, pid, segments, tracks, samples, sample_rate
        )
        await report(85, substage="assign")
    await report(100)
