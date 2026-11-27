# CamDub Studio

Local Chinese-to-Khmer video dubbing workspace. Transcribe, translate, refine, generate Khmer voice audio, edit, and export subtitles or video.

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
