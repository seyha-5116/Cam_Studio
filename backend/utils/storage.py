"""Discover local storage destinations and keep project media on the chosen drive."""
from __future__ import annotations

import ctypes
import os
import tempfile
import shutil
from pathlib import Path
from typing import Any

MIN_FREE_GB = 1.0
APP_FOLDER = "KhmerDubData"
MIB = 1024 * 1024
GIB = 1024 * MIB
WORKSPACE_MARGIN_BYTES = 500 * MIB


def ensure_writable_directory(path: Path) -> Path:
    """Create a storage directory and verify that this process can write there."""
    path = path.expanduser().resolve()
    path.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(prefix=".khmerdub-write-check-", dir=path, delete=True):
        pass
    return path


def estimate_workspace_bytes(
    source_size_mb: float | None,
    duration_seconds: float | None,
) -> int:
    """Estimate peak workspace use, including uncompressed audio intermediates.

    Demucs keeps a stereo PCM input and float32 stems while the source and
    Whisper audio remain in the project workspace. A source-size multiplier
    alone substantially underestimates long videos.
    """
    if source_size_mb and source_size_mb > 0:
        source_bytes = int(source_size_mb * MIB)
    else:
        duration = max(0.0, float(duration_seconds or 0))
        source_bytes = int(duration * 2_000_000 / 8)
    duration = max(0.0, float(duration_seconds or 0))
    # Peak scratch estimate: 16-bit stereo input, float32 Demucs output plus
    # atomic target copy, and the 16 kHz mono Whisper WAV.
    audio_scratch_bytes = int(duration * (176_400 + 2 * 352_800 + 32_000))
    source_multiplier_estimate = source_bytes * 2.5 + WORKSPACE_MARGIN_BYTES
    expanded_audio_estimate = (
        source_bytes + audio_scratch_bytes + WORKSPACE_MARGIN_BYTES
    )
    return int(max(source_multiplier_estimate, expanded_audio_estimate))


def directory_size(path: Path) -> int:
    total = 0
    if not path.exists():
        return total
    try:
        for child in path.rglob("*"):
            try:
                if child.is_file():
                    total += child.stat().st_size
            except OSError:
                continue
    except OSError:
        # Permission changes must not prevent Settings from loading.
        pass
    return total


def _directory_is_writable(path: Path) -> bool:
    try:
        with tempfile.NamedTemporaryFile(prefix=".khmerdub-write-check-", dir=path, delete=True):
            pass
        return True
    except OSError:
        return False


def storage_snapshot(temp_dir: Path, projects: list[dict[str, Any]]) -> dict[str, Any]:
    # Reading Settings must continue to work when a removable drive is
    # disconnected or its permissions change; otherwise users cannot open
    # Settings to choose a replacement location.
    temp_dir = temp_dir.expanduser().absolute()
    probe_path = temp_dir
    while not probe_path.exists() and probe_path.parent != probe_path:
        probe_path = probe_path.parent
    try:
        disk = shutil.disk_usage(probe_path)
    except OSError:
        # A disconnected drive should produce a recoverable warning, not a 500
        # that prevents the user from opening Settings to select another one.
        disk = shutil.disk_usage(Path(tempfile.gettempdir()))
    exists = temp_dir.is_dir()
    writable = exists and _directory_is_writable(temp_dir)
    project_sizes = []
    for project in projects:
        folder = temp_dir / "projects" / str(project.get("id") or "")
        size = directory_size(folder)
        if size:
            project_sizes.append({"project_id": project["id"], "used_bytes": size})
    return {
        "temp_dir": str(temp_dir),
        "exists": exists,
        "writable": writable,
        # Only measure KhmerDub's managed workspaces. A user may choose a drive
        # root (for example E:\\); scanning that path would walk the whole disk
        # on every Settings refresh and make saving appear hung.
        "used_bytes": directory_size(temp_dir / "projects") if exists else 0,
        "free_bytes": disk.free,
        "total_bytes": disk.total,
        "projects": project_sizes,
        "minimum_free_bytes": GIB,
    }


def _drive_roots() -> list[tuple[str, Path]]:
    if os.name == "nt":
        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        mask = kernel32.GetLogicalDrives()
        roots: list[tuple[str, Path]] = []
        for index, letter in enumerate("ABCDEFGHIJKLMNOPQRSTUVWXYZ"):
            if not mask & (1 << index):
                continue
            root = Path(f"{letter}:\\")
            drive_type = kernel32.GetDriveTypeW(str(root))
            # Fixed, removable, and mapped network drives are valid destinations.
            if drive_type in (2, 3, 4):
                roots.append((f"{letter}:", root))
        return roots
    return [("/", Path("/"))]


def storage_root_for_drive(drive_id: str) -> Path:
    """Resolve only a currently mounted local drive id to the app storage root."""
    drive_id = (drive_id or "").strip()
    for available_id, root in _drive_roots():
        if drive_id.casefold() == available_id.casefold():
            return root / APP_FOLDER
    raise ValueError("The selected drive is not available. Choose a mounted drive and try again.")


def list_storage_drives() -> dict[str, Any]:
    drives: list[dict[str, Any]] = []
    for drive_id, root in _drive_roots():
        try:
            usage = shutil.disk_usage(root)
            free_gb = round(usage.free / 1024**3, 1)
            drives.append(
                {
                    "id": drive_id,
                    "label": f"Drive {drive_id}",
                    "path": str(root / APP_FOLDER),
                    "free_gb": free_gb,
                    "total_gb": round(usage.total / 1024**3, 1),
                    "available": usage.free >= MIN_FREE_GB * 1024**3,
                }
            )
        except OSError:
            continue

    drives.sort(key=lambda item: item["free_gb"], reverse=True)
    eligible = [item for item in drives if item["available"]]
    system_drive = Path.home().drive.rstrip("\\").casefold() if os.name == "nt" else ""
    secondary = [item for item in eligible if item["id"].casefold() != system_drive]
    recommended = max(secondary or eligible, key=lambda item: item["free_gb"])["id"] if eligible else None
    if recommended is None and drives:
        recommended = drives[0]["id"]
    return {"drives": drives, "recommended": recommended, "minimum_free_gb": MIN_FREE_GB}


def has_minimum_free_space(path: Path) -> bool:
    try:
        return shutil.disk_usage(path).free >= MIN_FREE_GB * 1024**3
    except OSError:
        return False
