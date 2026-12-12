# CamDub Studio v3.0

Local Chinese-to-Khmer video dubbing workspace. Transcribe, translate, refine, generate Khmer voice audio, edit, and export subtitles or video.

**Version 3.0** (2026-12-12) — full bug-fix and recovery release.

## What's new in v3.0

- **Your movies are safe:** the expired-workspace cleanup no longer deletes unexported projects. Only exported projects expire; manual cleanup asks for confirmation first.
- **Start works:** fixed the "error port 8000" timeout when uploading and starting a project — health probes are cached, heavy work runs off the event loop, uploads spool to the temp drive (not full C:), and timeouts are realistic for large files.
- **Clear Khmer errors:** every failure shows a structured Khmer message with a reason and a retry path — no more bare "(500)" or "port 8000" toasts.
- **AI check that finishes:** translation repair now saves progress batch by batch, retries once, then skips and reports fixed / remaining / needs-human lines with a Retry-failed button. One bad AI reply can no longer abort the whole repair.
- **Honest voice coverage:** coverage counts voice clips that actually exist on disk and contain audible voice (not just database rows). Export refuses to render with missing or silent dialogue and names the line.
- **Recovery tools:** relink a missing source video, regenerate background audio, and regenerate only the missing voice clips (resumable) instead of starting over.
- **New Editor UI:** reference-layout editor with virtualized subtitle lines, honest disabled controls where no backend exists yet, and version **v3.0** shown in the sidebar, Settings, and `/api/health`.


## Start

Double-click `start.cmd`, or run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\start.ps1
```

The launcher starts the backend at `http://127.0.0.1:8000` and the web app at `http://127.0.0.1:3000`, then opens the browser. Logs are written to `run-logs/`.

First-time setup requires Python 3.10+, Node.js 20+, FFmpeg, and installed dependencies (see [docs/setup.md](docs/setup.md)). Configure translation and voice providers in the app's **Settings** page.

## Folder map

| Path | What it is |
|---|---|
| `backend/` | Python FastAPI API, pipeline, providers, utilities, tests |
| `frontend/` | Next.js 14 web app |
| `docs/` | Setup, architecture, troubleshooting, editor, processing, and export guides; `docs/archive/` holds older notes unchanged |
| `scripts/` | One-off maintenance utilities |
| `data/` | Your projects, videos, subtitles, voice clips, and database — never delete or move |
| `run-logs/` | Runtime and diagnostic logs |
| `.venv/` | Local Python environment — keep it |
| `CHANGELOG.md` | Consolidated change history |

## Guides

- [Setup and upgrade](docs/setup.md)
- [Architecture](docs/architecture.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Editor](docs/editor.md)
- [Processing](docs/processing.md)
- [Export](docs/export.md)
- [Changelog](CHANGELOG.md)

The app is local-first: do not expose the development ports to the public internet. Technical identifiers such as `khmerdub.db`, `KHMERDUB_TEMP_DIR`, and export filenames are intentionally unchanged for compatibility with existing projects.
