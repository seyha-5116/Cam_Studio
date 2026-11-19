"""Media tooling: yt-dlp, ffmpeg/ffprobe, proxy transcode, waveform, thumbnails.

Every helper is capability-checked. Missing binaries raise ``MediaUnavailable``
with a Khmer message that can be shown directly in the UI.
"""
from __future__ import annotations

import os
import re
import logging
import shutil
import subprocess
from pathlib import Path
from typing import Any, Callable
from uuid import uuid4

import config

LOGGER = logging.getLogger(__name__)


class MediaUnavailable(RuntimeError):
    """A required external binary/model is not installed."""


def _which(name: str, configured: str = "") -> str | None:
    if configured:
        candidate = Path(configured)
        if candidate.exists():
            return str(candidate)
    return shutil.which(name)


def ffmpeg() -> str | None:
    found = _which("ffmpeg", config.FFMPEG_BIN)
    if found:
        return found
    try:  # optional bundled binary (imageio-ffmpeg)
        import imageio_ffmpeg  # type: ignore

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def ffprobe() -> str | None:
    found = _which("ffprobe", config.FFPROBE_BIN)
    if found:
        return found
    # Some bundled distributions only ship ffmpeg; probe through it as fallback.
    return None


def ytdlp_status() -> dict[str, Any]:
    try:
        import yt_dlp  # type: ignore

        return {"ok": True, "version": getattr(yt_dlp.version, "__version__", "unknown")}
    except Exception as exc:  # pragma: no cover - depends on environment
        return {"ok": False, "error": str(exc)}


def _run(args: list[str], timeout: int = 60) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout)


def _duration_from_ffmpeg_output(output: str) -> float | None:
    """Read duration from FFmpeg's input header or its progress output."""
    match = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", output)
    if not match:
        match = re.search(r"time=(\d+):(\d+):(\d+(?:\.\d+)?)", output)
    if not match:
        return None
    hours, minutes, seconds = match.groups()
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


def ensure_ffmpeg() -> str:
    exe = ffmpeg()
    if not exe:
        raise MediaUnavailable(
            "រកមិនឃើញ FFmpeg។ សូមដំឡើង FFmpeg ហើយបន្ថែមទៅ PATH ដើម្បីដំណើរការវីដេអូ។"
        )
    return exe


def ffmpeg_ok() -> dict[str, Any]:
    exe = ffmpeg()
    if not exe:
        return {"ok": False, "error": "FFmpeg not found on PATH", "path": None}
    try:
        out = _run([exe, "-version"], timeout=10)
        first = (out.stdout or "").splitlines()[0] if out.stdout else ""
        return {"ok": out.returncode == 0, "path": exe, "version": first.strip()}
    except Exception as exc:
        return {"ok": False, "error": str(exc), "path": exe}


def ffprobe_ok() -> dict[str, Any]:
    exe = ffprobe()
    if not exe:
        return {
            "ok": False,
            "error": "FFprobe not found on PATH (install the full FFmpeg build)",
            "path": None,
        }
    try:
        out = _run([exe, "-version"], timeout=10)
        first = (out.stdout or "").splitlines()[0] if out.stdout else ""
        return {"ok": out.returncode == 0, "path": exe, "version": first.strip()}
    except Exception as exc:
        return {"ok": False, "error": str(exc), "path": exe}


def probe_duration(path: Path) -> float | None:
    if not path.exists():
        return None
    exe = ffprobe()
    if exe:
        try:
            out = _run(
                [
                    exe,
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration",
                    "-of",
                    "default=noprint_wrappers=1:nokey=1",
                    str(path),
                ],
                timeout=30,
            )
            return float(out.stdout.strip())
        except Exception:
            pass
    # imageio-ffmpeg ships ffmpeg only. Ask it to print the input header and
    # parse Duration without decoding a potentially hours-long video.
    ff = ffmpeg()
    if not ff:
        return None
    try:
        out = _run([ff, "-hide_banner", "-i", str(path)], timeout=30)
        return _duration_from_ffmpeg_output(out.stderr or "")
    except Exception:
        pass
    return None


# --------------------------------------------------------------------------- #
# yt-dlp
# --------------------------------------------------------------------------- #
def _info_has_drm(info: dict[str, Any]) -> bool:
    if info.get("_has_drm") or info.get("drm"):
        return True
    for fmt in info.get("formats") or []:
        if fmt.get("drm") or fmt.get("has_drm"):
            return True
    return False


def _warnings_for(info: dict[str, Any], size_mb: float | None) -> list[str]:
    warnings: list[str] = []
    if info.get("is_live"):
        warnings.append("នេះជាការផ្សាយផ្ទាល់ (live) — មិនគាំទ្រការទាញយកទេ។")
    if info.get("_type") == "playlist" or info.get("entries"):
        warnings.append("នេះជា playlist — សូមបញ្ចូលតំណវីដេអូតែមួយ។")
    if _info_has_drm(info):
        warnings.append(
            "វីដេអូនេះមានការការពារ DRM។ មិនអាចទាញយកបានទេ ហើយយើងមិនគាំទ្រការបំពាន DRM ឡើយ។"
        )
    if size_mb and config.MAX_SOURCE_MB and size_mb > config.MAX_SOURCE_MB:
        warnings.append(
            f"ឯកសារធំជាងកម្រិតកំណត់ ({size_mb:.0f}MB > {config.MAX_SOURCE_MB}MB)។"
        )
    return warnings


def preview_url(url: str) -> dict[str, Any]:
    """Fetch metadata only (no download) and validate the source."""
    try:
        import yt_dlp  # type: ignore
    except Exception as exc:
        raise MediaUnavailable(
            "រកមិនឃើញ yt-dlp។ សូមដំឡើងដោយ `pip install yt-dlp`។"
        ) from exc

    ff = ffmpeg()
    params = {
        "quiet": True,
        "no_warnings": True,
        # Pass the executable itself (not its folder): bundled builds such as
        # imageio-ffmpeg ship a versioned filename that yt-dlp cannot discover
        # by scanning the directory for ``ffmpeg``.
        "ffmpeg_location": ff,
        "noplaylist": True,
        "skip_download": True,
        "socket_timeout": 20,
        "extract_flat": False,
    }
    try:
        with yt_dlp.YoutubeDL(params) as ydl:
            info = ydl.extract_info(url, download=False)
    except Exception as exc:
        LOGGER.exception("Video URL metadata lookup failed")
        error_text = str(exc).casefold()
        if "winerror 10013" in error_text or "access permissions" in error_text:
            message = (
                "ការភ្ជាប់ទៅវីដេអូត្រូវបានរារាំងដោយបរិស្ថានដែលកំពុងបើកកម្មវិធី។ "
                "សូមបិទកម្មវិធី ហើយបើក `start.cmd` ពី Windows ធម្មតា នៅក្រៅ Codex sandbox "
                "ឬផ្ទុកឯកសារ MP4 ដោយផ្ទាល់។"
            )
        elif any(marker in error_text for marker in (
            "failed to establish a new connection", "connection refused", "timed out",
            "unable to download api page", "network is unreachable",
        )):
            message = (
                "កម្មវិធីមិនអាចភ្ជាប់ទៅសេវាវីដេអូបានទេ។ សូមពិនិត្យអ៊ីនធឺណិត ឬ firewall របស់កុំព្យូទ័រ "
                "ហើយសាកម្តងទៀត។ អ្នកក៏អាចផ្ទុកឯកសារ MP4 ដោយផ្ទាល់បានដែរ។"
            )
        elif any(marker in error_text for marker in (
            "video unavailable", "video is unavailable", "not found", "404",
        )):
            message = (
                "រកមិនឃើញវីដេអូនេះទេ។ សូមពិនិត្យតំណ និងអក្សរធំ/តូចរបស់ video ID "
                "ព្រោះ YouTube បែងចែកអក្សរធំ និងតូច។"
            )
        elif any(marker in error_text for marker in ("unsupported url", "not a valid url")):
            message = "តំណនេះមិនទាន់គាំទ្រទេ។ សូមប្រើតំណវីដេអូសាធារណៈ ឬផ្ទុកឯកសារ MP4 ដោយផ្ទាល់។"
        elif any(marker in error_text for marker in ("private video", "login required", "sign in to confirm", "members-only")):
            message = "វីដេអូនេះត្រូវការ login ឬមិនសាធារណៈ។ សូមប្រើវីដេអូដែលអាចមើលជាសាធារណៈ ឬផ្ទុក MP4 ដោយផ្ទាល់។"
        else:
            message = "មិនអាចពិនិត្យវីដេអូបានទេ។ សូមពិនិត្យតំណ ហើយសាកម្តងទៀត ឬផ្ទុក MP4 ដោយផ្ទាល់។"
        raise ValueError(message) from exc

    if not info:
        raise ValueError("មិនអាចអានព័ត៌មានវីដេអូបានទេ។")
    if info.get("_type") == "playlist" or info.get("entries"):
        raise ValueError("តំណនេះជា playlist។ សូមបញ្ចូលតំណវីដេអូតែមួយ។")
    if info.get("is_live"):
        raise ValueError("មិនគាំទ្រការផ្សាយផ្ទាល់ (live stream)។")
    if _info_has_drm(info):
        raise ValueError(
            "វីដេអូនេះមាន DRM ហើយមិនអាចទាញយកបានទេ។ យើងមិនគាំទ្រការបំពាន DRM ឡើយ។"
        )

    size = info.get("filesize") or info.get("filesize_approx")
    size_mb = round(size / (1024 * 1024), 1) if size else None
    return {
        "title": info.get("title") or "គ្មានចំណងជើង",
        "duration": info.get("duration"),
        "thumbnail": info.get("thumbnail"),
        "uploader": info.get("uploader") or info.get("channel"),
        "webpage_url": info.get("webpage_url") or url,
        "extractor": info.get("extractor_key") or info.get("extractor"),
        "size_mb": size_mb,
        "warnings": _warnings_for(info, size_mb),
        "rights_required": True,
    }


def download_video(
    url: str,
    out_dir: Path,
    *,
    progress: Callable[[float, str], None] | None = None,
) -> Path:
    """Download the best video+audio and return the resulting mp4 path."""
    try:
        import yt_dlp  # type: ignore
    except Exception as exc:
        raise MediaUnavailable("រកមិនឃើញ yt-dlp។ សូមដំឡើងដោយ `pip install yt-dlp`។") from exc

    out_dir.mkdir(parents=True, exist_ok=True)
    target = out_dir / "source.%(ext)s"

    def hook(status: dict[str, Any]) -> None:
        if not progress:
            return
        if status.get("status") == "downloading":
            total = status.get("total_bytes") or status.get("total_bytes_estimate") or 0
            done = status.get("downloaded_bytes") or 0
            pct = (done / total * 100) if total else 0
            progress(pct, f"កំពុងទាញយក… {pct:.0f}%")
        elif status.get("status") == "finished":
            progress(100, "ទាញយករួចរាល់")

    ff = ffmpeg()
    params: dict[str, Any] = {
        "outtmpl": str(target),
        # Merge only when FFmpeg is available; otherwise request a single
        # ready-to-play MP4 so yt-dlp never needs a post-processing merge.
        "format": "bv*[height<=720]+ba/b[height<=720]/b" if ff else "b[ext=mp4]/b",
        "ffmpeg_location": ff,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "socket_timeout": 30,
        "retries": 10,
        "fragment_retries": 10,
        "concurrent_fragment_downloads": 4,
        "continuedl": True,
        "abort_on_error": False,
        "progress_hooks": [hook],
        "overwrites": False,
    }
    if ff:
        params["merge_output_format"] = "mp4"
    with yt_dlp.YoutubeDL(params) as ydl:
        info = ydl.extract_info(url, download=True)
    if not info:
        raise RuntimeError("ការទាញយកបរាជ័យ។")
    if info.get("is_live") or _info_has_drm(info):
        raise RuntimeError("វីដេអូនេះមិនអាចទាញយកបានទេ (live/DRM)។")
    # yt-dlp leaves ``.part`` files when a network request is interrupted.
    # They are resumable, but they are not usable media and must never be
    # returned as a successful download.
    candidates = sorted(
        (
            path
            for path in out_dir.glob("source.*")
            if path.is_file() and not path.name.endswith((".part", ".ytdl"))
        ),
        key=lambda p: p.stat().st_size,
        reverse=True,
    )
    if not candidates:
        raise RuntimeError("រកមិនឃើញឯកសារដែលទាញយកបានទេ។")
    return candidates[0]


# --------------------------------------------------------------------------- #
# FFmpeg helpers
# --------------------------------------------------------------------------- #
def make_thumbnail(src: Path, dst: Path, at: float = 1.0) -> bool:
    exe = ffmpeg()
    if not exe:
        return False
    dst.parent.mkdir(parents=True, exist_ok=True)
    try:
        _run(
            [exe, "-y", "-ss", str(max(0, at)), "-i", str(src), "-frames:v", "1", "-vf", "scale=640:-2", str(dst)],
            timeout=60,
        )
        return dst.exists()
    except Exception:
        return False


def make_proxy(src: Path, dst: Path, height: int = 720) -> bool:
    exe = ensure_ffmpeg()
    dst.parent.mkdir(parents=True, exist_ok=True)
    try:
        _run(
            [
                exe, "-y", "-i", str(src),
                "-vf", f"scale=-2:{height}",
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                "-c:a", "aac", "-b:a", "128k",
                "-movflags", "+faststart",
                str(dst),
            ],
            timeout=60 * 60,
        )
        return dst.exists()
    except Exception:
        return False


def extract_audio(src: Path, dst: Path, sample_rate: int = 16000) -> bool:
    exe = ensure_ffmpeg()
    dst.parent.mkdir(parents=True, exist_ok=True)
    try:
        _run(
            [exe, "-y", "-i", str(src), "-vn", "-ac", "1", "-ar", str(sample_rate), str(dst)],
            timeout=60 * 60,
        )
        return dst.is_file() and dst.stat().st_size > 44
    except Exception:
        # A failed FFmpeg run may leave a truncated WAV. Never let a later
        # resume treat that file as a completed extraction.
        try:
            dst.unlink(missing_ok=True)
        except OSError:
            LOGGER.warning("Could not remove incomplete audio file %s", dst)
        return False


def extract_stereo_audio(src: Path, dst: Path, sample_rate: int = 44100) -> None:
    """Extract stereo PCM audio for source separation without discarding spatial cues."""
    exe = ensure_ffmpeg()
    dst.parent.mkdir(parents=True, exist_ok=True)
    try:
        _run(
            [
                exe, "-y", "-i", str(src), "-vn", "-ac", "2", "-ar",
                str(sample_rate), "-c:a", "pcm_s16le", str(dst),
            ],
            timeout=60 * 60,
        )
    except Exception as exc:
        LOGGER.exception("Could not extract stereo audio from %s", src)
        raise RuntimeError(f"Could not extract stereo audio from {src.name}") from exc
    if not dst.is_file() or dst.stat().st_size <= 44:
        raise RuntimeError(f"FFmpeg produced an empty stereo audio file for {src.name}")


SPEECH_SAMPLE_RATE = 44100
# Khmer speech can begin with a soft consonant; -50 dB only removes true
# digital silence / encoder padding, not the start of a word.
SILENCE_THRESHOLD = "-50dB"


def normalize_speech(src: Path, dst: Path, sample_rate: int = SPEECH_SAMPLE_RATE) -> bool:
    """Trim leading/trailing silence and rewrite a TTS clip as exact PCM.

    Edge-TTS returns MP3, which carries encoder delay and a container duration
    that can disagree with the decoded audio. Both make the voice start late and
    let an export trim the final consonant. Rendering the clip once to PCM with
    the silence removed keeps the measured duration exact and aligns the first
    phoneme with the character's line.
    """
    exe = ffmpeg()
    if not exe or not src.is_file():
        return False
    dst.parent.mkdir(parents=True, exist_ok=True)
    temp = dst.with_name(f"{dst.stem}.{uuid4().hex}.tmp{dst.suffix}")
    trim = (
        f"silenceremove=start_periods=1:start_threshold={SILENCE_THRESHOLD}:"
        "detection=peak"
    )
    audio_filter = f"{trim},areverse,{trim},areverse"
    try:
        result = _run(
            [
                exe,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(src),
                "-af",
                audio_filter,
                "-ar",
                str(sample_rate),
                "-ac",
                "2",
                "-c:a",
                "pcm_s16le",
                str(temp),
            ],
            timeout=120,
        )
        if result.returncode != 0 or not temp.is_file() or temp.stat().st_size <= 44:
            LOGGER.warning(
                "Speech normalization failed for %s: %s",
                src,
                (result.stderr or "").strip()[-500:],
            )
            return False
        measured = clip_duration(temp)
        if not measured or measured <= 0.05:
            return False
        os.replace(temp, dst)
        return True
    except Exception:
        LOGGER.warning("Speech normalization failed for %s", src, exc_info=True)
        return False
    finally:
        try:
            if temp.exists():
                temp.unlink()
        except OSError:
            pass


def clip_duration(path: Path) -> float | None:
    return probe_duration(path)


def waveform_peaks(src: Path, buckets: int = 600) -> list[float]:
    """Return normalized peak amplitudes without decoding in the browser."""
    exe = ffmpeg()
    if not exe or not src.exists():
        return []
    try:
        proc = subprocess.run(
            [
                exe, "-v", "error", "-i", str(src), "-vn",
                "-ac", "1", "-ar", "4000", "-f", "s16le", "-",
            ],
            capture_output=True,
            timeout=300,
        )
        import numpy as np  # numpy is a lightweight common dependency

        samples = np.frombuffer(proc.stdout, dtype=np.int16).astype("float32")
        if samples.size == 0:
            return []
        samples = np.abs(samples)
        size = max(1, samples.size // buckets)
        trimmed = samples[: size * buckets].reshape(buckets, size).max(axis=1)
        peak = float(trimmed.max()) or 1.0
        return [round(float(v / peak), 4) for v in trimmed]
    except Exception:
        return []


def srt_duration_ok(path: Path) -> float | None:
    return clip_duration(path)


def has_audio(path: Path) -> bool:
    exe = ffprobe()
    if not path.exists():
        return False
    if exe:
        try:
            out = _run(
                [
                    exe, "-v", "error", "-select_streams", "a:0",
                    "-show_entries", "stream=codec_type",
                    "-of", "csv=p=0", str(path),
                ],
                timeout=30,
            )
            return "audio" in (out.stdout or "")
        except Exception:
            LOGGER.warning("FFprobe audio detection failed for %s; trying FFmpeg", path, exc_info=True)

    ff = ffmpeg()
    if not ff:
        return True
    try:
        out = _run([ff, "-hide_banner", "-i", str(path)], timeout=30)
        return bool(re.search(r"\bAudio:", out.stderr or "", re.IGNORECASE))
    except Exception:
        LOGGER.warning("FFmpeg audio detection failed for %s", path, exc_info=True)
        return False
