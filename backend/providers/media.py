"""Media tooling: yt-dlp, ffmpeg/ffprobe, proxy transcode, waveform, thumbnails.

Every helper is capability-checked. Missing binaries raise ``MediaUnavailable``
with a Khmer message that can be shown directly in the UI.
"""
from __future__ import annotations

import json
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

# YouTube player clients tried in order when the default web client is
# bot-checked (see preview_url / download_video). Web first (best quality
# + cookies), then android_music (720p DASH where plain android only
# offers 360p), then android as a last resort.
YOUTUBE_PLAYER_CLIENTS: tuple[str, ...] = ("web", "android_music", "android")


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


# Probe results cached per (path, size, mtime): ingest, the project API and
# later stages used to ffprobe the same source several times. One ffprobe
# call now serves them all for the lifetime of the process.
_PROBE_CACHE: dict[tuple[str, int, float], dict[str, Any]] = {}
_PROBE_CACHE_MAX = 64


def _probe_via_ffmpeg(path: Path) -> dict[str, Any] | None:
    """Header-only probe for builds that ship ffmpeg without ffprobe.

    Runs ``ffmpeg -i`` (no decoding) and parses Duration / Stream lines.
    """
    ff = ffmpeg()
    if not ff:
        return None
    try:
        out = _run([ff, "-hide_banner", "-i", str(path)], timeout=30)
    except Exception:
        return None
    text = out.stderr or ""
    duration = _duration_from_ffmpeg_output(text)
    audio_match = re.search(r"Stream #\d+:\d+.*Audio:\s*([a-z0-9_]+)", text)
    if duration is None and "Audio:" not in text and "Video:" not in text:
        return None
    return {
        "duration": duration,
        "has_audio": "Audio:" in text,
        "has_video": "Video:" in text,
        "audio_codec": audio_match.group(1) if audio_match else None,
        "video_codec": None,
        "width": None,
        "height": None,
    }


def probe(path: Path) -> dict[str, Any] | None:
    """Probe a file once and cache duration + stream info.

    Returns None when neither ffprobe nor ffmpeg can read the file at all.
    The cache key includes size + mtime, so a replaced file is re-probed.
    """
    if not path.exists():
        return None
    try:
        stat = path.stat()
    except OSError:
        return None
    key = (str(path), stat.st_size, stat.st_mtime)
    cached = _PROBE_CACHE.get(key)
    if cached is not None:
        return dict(cached)
    result: dict[str, Any] | None = None
    exe = ffprobe()
    if exe:
        try:
            out = _run(
                [
                    exe, "-v", "error",
                    "-show_entries", "format=duration",
                    "-show_entries",
                    "stream=codec_type,codec_name,width,height,sample_rate,channels",
                    "-of", "json",
                    str(path),
                ],
                timeout=30,
            )
            data = json.loads(out.stdout or "{}")
            streams = data.get("streams") or []
            audio = next(
                (s for s in streams if s.get("codec_type") == "audio"), None
            )
            video = next(
                (s for s in streams if s.get("codec_type") == "video"), None
            )
            duration = (data.get("format") or {}).get("duration")
            result = {
                "duration": float(duration) if duration else None,
                "has_audio": audio is not None,
                "has_video": video is not None,
                "audio_codec": (audio or {}).get("codec_name"),
                "video_codec": (video or {}).get("codec_name"),
                "width": (video or {}).get("width"),
                "height": (video or {}).get("height"),
            }
        except Exception:
            result = None
    if result is None:
        # imageio-ffmpeg ships ffmpeg only. Ask it to print the input header
        # and parse Duration without decoding a potentially hours-long video.
        result = _probe_via_ffmpeg(path)
    if result is None:
        return None
    if len(_PROBE_CACHE) >= _PROBE_CACHE_MAX:
        _PROBE_CACHE.clear()
    _PROBE_CACHE[key] = result
    return dict(result)


def probe_duration(path: Path) -> float | None:
    """Duration from the cached single probe (no repeated ffprobe calls)."""
    info = probe(path)
    return info.get("duration") if info else None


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
    # Try every player client in order (same bot-check fallback as
    # download_video): the default web client is bot-checked from some
    # IPs/networks, and a fallback client can still read the metadata.
    last_error: Exception | None = None
    info: dict[str, Any] | None = None
    for client in YOUTUBE_PLAYER_CLIENTS:
        attempt_params = dict(params)
        attempt_params["extractor_args"] = {"youtube": {"player_client": [client]}}
        try:
            with yt_dlp.YoutubeDL(attempt_params) as ydl:
                info = ydl.extract_info(url, download=False)
            if info:
                break
        except Exception as exc:  # noqa: BLE001 - try the next client
            last_error = exc
            LOGGER.warning("Video URL metadata lookup with player_client=%s failed: %s", client, exc)
            continue
    if not info:
        if last_error is None:
            raise ValueError("មិនអាចអានព័ត៌មានវីដេអូបានទេ។")
        LOGGER.exception("Video URL metadata lookup failed")
        exc = last_error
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



def _download_error_message(exc: Exception) -> str:
    """Turn a yt-dlp failure into a clear Khmer error for the UI.

    The most common case is YouTube's bot check ("Sign in to confirm
    you're not a bot" / HTTP 429): the download never starts, so Ingest
    used to sit at 2% with no explanation. Tell the user what happened
    and what to do instead (upload the MP4 file directly).
    """
    low = str(exc).casefold()
    if any(m in low for m in ("sign in to confirm", "not a bot", "login required", "429", "too many requests")):
        return (
            "YouTube បានបដិសេធការទាញយក (bot check / sign-in required)។ "
            "សូមទាញយកវីដេអូជា MP4 នៅលើកុំព្យូទ័ររបស់អ្នក (yt-dlp ជាមួយ --cookies-from-browser) "
            "ហើយ upload ឯកសារចូល CamDub Studio ជំនួសឱ្យដាក់លីង។"
        )
    if any(m in low for m in ("private video", "video unavailable", "video is unavailable", "not found", "404")):
        return "រកមិនឃើញវីដេអូនេះទេ ឬវីដេអូជា private។ សូមពិនិត្យតំណ ឬ upload ឯកសារ MP4 ដោយផ្ទាល់។"
    if any(m in low for m in ("timed out", "timeout", "failed to establish", "connection refused", "network is unreachable")):
        return (
            "ការភ្ជាប់ទៅ YouTube បានបរាជ័យ (timeout / គ្មានអ៊ីនធឺណិត)។ "
            "សូមពិនិត្យអ៊ីនធឺណិត ហើយសាកម្តងទៀត ឬ upload ឯកសារ MP4 ដោយផ្ទាល់។"
        )
    return f"ការទាញយកវីដេអូបរាជ័យ៖ {exc}"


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
    base_params: dict[str, Any] = {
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
        base_params["merge_output_format"] = "mp4"
    # YouTube bot-checks the default web client from some IPs/networks and
    # the download then never starts (Ingest sat at 2% forever). Try other
    # player clients in order: web first (best quality + cookies), then
    # android_music (offers 720p DASH where plain android only offers 360p),
    # then android as a last resort. A failed client must not hide the
    # real reason: the last error is re-raised as a clear Khmer message.
    last_error: Exception | None = None
    info: dict[str, Any] | None = None
    for client in YOUTUBE_PLAYER_CLIENTS:
        params = dict(base_params)
        params["extractor_args"] = {"youtube": {"player_client": [client]}}
        try:
            with yt_dlp.YoutubeDL(params) as ydl:
                info = ydl.extract_info(url, download=True)
            if info:
                break
        except Exception as exc:  # noqa: BLE001 - try the next client
            last_error = exc
            LOGGER.warning("yt-dlp download with player_client=%s failed: %s", client, exc)
            continue
    if not info:
        raise RuntimeError(_download_error_message(last_error)) if last_error else RuntimeError("ការទាញយកបរាជ័យ។")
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


def extract_audio(
    src: Path,
    dst: Path,
    sample_rate: int = 16000,
    *,
    progress: Callable[[float], None] | None = None,
    total_duration: float | None = None,
) -> bool:
    """Extract mono PCM audio with a single FFmpeg call.

    ``progress`` (0-100, extraction only) is reported from FFmpeg's
    ``-progress`` output when ``total_duration`` is known, so ingest can
    show real movement instead of sitting at 2% for an hour.
    """
    exe = ensure_ffmpeg()
    dst.parent.mkdir(parents=True, exist_ok=True)
    base_args = [
        exe, "-y", "-v", "error", "-nostdin", "-i", str(src),
        "-vn", "-ac", "1", "-ar", str(sample_rate),
        "-c:a", "pcm_s16le", str(dst),
    ]
    try:
        if progress is not None and total_duration:
            _run_with_progress(base_args, progress, total_duration)
        else:
            _run(base_args, timeout=60 * 60)
        return dst.is_file() and dst.stat().st_size > 44
    except Exception:
        # A failed FFmpeg run may leave a truncated WAV. Never let a later
        # resume treat that file as a completed extraction.
        try:
            dst.unlink(missing_ok=True)
        except OSError:
            LOGGER.warning("Could not remove incomplete audio file %s", dst)
        return False


def _run_with_progress(
    args: list[str], progress: Callable[[float], None], total_duration: float
) -> None:
    """Run FFmpeg with ``-progress pipe:1`` and translate out_time to 0-100."""
    import tempfile

    # -progress goes before -i; stderr goes to a temp file so a chatty
    # build cannot deadlock the stdout progress pipe.
    progress_args = args[:5] + ["-progress", "pipe:1"] + args[5:]
    with tempfile.TemporaryFile(mode="w+") as err_file:
        proc = subprocess.Popen(
            progress_args,
            stdout=subprocess.PIPE,
            stderr=err_file,
            text=True,
            bufsize=1,
        )
        try:
            assert proc.stdout is not None
            last_pct = -1.0
            for line in proc.stdout:
                if line.startswith("out_time_ms="):
                    try:
                        ms = int(line.split("=", 1)[1].strip())
                    except ValueError:
                        continue
                    pct = min(100.0, max(0.0, ms / 1000.0 / total_duration * 100))
                    if pct >= last_pct + 1:
                        last_pct = pct
                        progress(pct)
                elif line.startswith("progress=end"):
                    progress(100.0)
            returncode = proc.wait(timeout=60 * 60)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            raise RuntimeError("FFmpeg audio extraction timed out") from None
        if returncode != 0:
            err_file.seek(0)
            detail = err_file.read()[-1000:]
            raise RuntimeError(f"FFmpeg audio extraction failed: {detail}")


def _audio_cache_sidecar(dst: Path) -> Path:
    return dst.with_suffix(".ingest.json")


def extract_audio_cached(
    src: Path,
    dst: Path,
    sample_rate: int = 16000,
    *,
    progress: Callable[[float], None] | None = None,
    total_duration: float | None = None,
) -> tuple[bool, bool]:
    """Extract audio, reusing a previous extraction for the same source.

    Returns (ok, reused). A sidecar JSON records the source path/size/mtime
    and sample rate, so a re-run (or a retry after a crash) skips the whole
    FFmpeg pass when the extracted WAV already matches this source.
    """
    if dst.is_file() and dst.stat().st_size > 44:
        try:
            meta = json.loads(
                _audio_cache_sidecar(dst).read_text(encoding="utf-8")
            )
            stat = src.stat()
            if (
                meta.get("src") == str(src)
                and meta.get("size") == stat.st_size
                and meta.get("mtime") == stat.st_mtime
                and meta.get("sample_rate") == sample_rate
            ):
                return True, True
        except (OSError, ValueError, KeyError):
            pass
    ok = extract_audio(
        src, dst, sample_rate, progress=progress, total_duration=total_duration
    )
    if ok:
        try:
            stat = src.stat()
            _audio_cache_sidecar(dst).write_text(
                json.dumps(
                    {
                        "src": str(src),
                        "size": stat.st_size,
                        "mtime": stat.st_mtime,
                        "sample_rate": sample_rate,
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
        except OSError:
            LOGGER.debug("Could not write audio cache sidecar for %s", dst)
    return ok, False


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


def _waveform_peaks_from_wav(src: Path, buckets: int) -> list[float] | None:
    """Peak-per-bucket straight from a PCM16 WAV (no second FFmpeg decode).

    Ingest already decoded the source once into full.wav; re-decoding it
    with FFmpeg just for a waveform display wasted a full pass. Reads the
    file in small blocks so a multi-hour WAV never sits fully in RAM.
    Returns None when the file is not plain PCM16 WAV.
    """
    import wave

    import numpy as np

    try:
        handle = wave.open(str(src), "rb")
    except Exception:
        return None
    with handle:
        if handle.getsampwidth() != 2:
            return None
        channels = handle.getnchannels()
        n_frames = handle.getnframes()
        if n_frames <= 0 or buckets <= 0:
            return []
        peaks = np.zeros(buckets, dtype=np.float64)
        block_frames = 1 << 16
        pos = 0
        while True:
            raw = handle.readframes(block_frames)
            if not raw:
                break
            samples = np.frombuffer(raw, dtype="<i2").astype(np.float32)
            if channels > 1:
                samples = samples.reshape(-1, channels).mean(axis=1)
            samples = np.abs(samples)
            n = len(samples)
            first_bucket = pos * buckets // n_frames
            last_bucket = (pos + n - 1) * buckets // n_frames
            for bucket in range(first_bucket, last_bucket + 1):
                start = (bucket * n_frames + buckets - 1) // buckets
                end = ((bucket + 1) * n_frames + buckets - 1) // buckets
                lo = max(start, pos) - pos
                hi = min(end, pos + n) - pos
                if hi > lo:
                    value = float(samples[lo:hi].max())
                    if value > peaks[bucket]:
                        peaks[bucket] = value
            pos += n
    if pos == 0:
        return []
    peak = float(peaks.max()) or 1.0
    return [round(float(v / peak), 4) for v in peaks]


def waveform_peaks(src: Path, buckets: int = 600) -> list[float]:
    """Return normalized peak amplitudes without decoding in the browser."""
    fast = _waveform_peaks_from_wav(src, buckets)
    if fast is not None:
        return fast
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
    """Audio-stream check via the cached single probe (no extra ffprobe)."""
    if not path.exists():
        return False
    info = probe(path)
    if info is not None:
        return bool(info.get("has_audio"))
    # No probe binary could read the file at all; assume audio so a later
    # stage fails loudly with a real error instead of silently skipping.
    if not ffmpeg():
        return True
    return False
