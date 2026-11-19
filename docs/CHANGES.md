# KhmerDub Studio — Changes (2026-11-09, G1–G13 follow-up)

## 2026-11-13 — temporary processing and choose-at-download workflow

- URL preview reads metadata only; new project workspaces use the configured temporary folder. Each project tracks its working root so changing Settings does not orphan existing files.
- Added space estimates, configurable temp path/upload limit/retention, a cleanup-now action, scheduled expired-workspace cleanup, and cleanup after successful browser saves.
- Export files stream with byte-range support. The export screen offers browser file/folder pickers so the user chooses the destination after processing.
- Settings now has a clickable drive/folder browser with one-click temporary-folder creation. URL inspection shows a short network/access explanation with retry and upload actions instead of a raw yt-dlp exception.
- Verification: backend unit tests and Next.js production build.

Time budget requested: **20 minutes**. This repo has now had two implementation passes. The first pass was measured at **~29 minutes** (23:41 → 00:05 plus ~5 min exploration). A wall-clock timer was **not** run for this follow-up, so no “20 minutes” claim is made; the combined work is longer than the requested budget. Items that still need a real pipeline run are marked PARTIAL instead of falsely FIXED.

Scope: the “New project” page and the backend paths it touches. Previous rounds (F1–F13) are summarized at the end.

## Status by finding

| ID | Status | What changed |
|---|---|---|
| G1 | FIXED | LLM removed from start blockers. `start_blockers` now covers only ingest/STT/TTS prerequisites; `llm_blocker` is reported separately and `can_start` stays true without a key. `jobs.py` pauses at Translate instead of blocking start. Home shows a Khmer notice with “Set AI key” + install help. |
| G2 | FIXED | Toasts: only success auto-dismisses; errors/info persist, support an action button and “copy details”. Start flow shows a paused-at-Translate notice with an action to Settings. |
| G3 | FIXED (UI) | Added `hard_subtitles` + `subtitle_region` columns, create-form toggle, and export options: subtitle placement (bottom/top), cover original with **blur** or **solid bar**. Export page now shows a 16:9 preview with a draggable cover rectangle (fraction coordinates) and sends `subtitle_region`; backend accepts both pixel and 0–1 fractional regions and builds ffmpeg expressions. Not render-tested with real FFmpeg. |
| G4 | FIXED | `utils/title.py` strips `[ENG SUB]`, `【高清】`, `#hashtags`, emoji, bare `1080p/4K/HD`, collapses whitespace and trims to 80 chars on a word boundary. Frontend mirror in `lib/title.ts`, live counter + original-title restore. Unit-tested. |
| G5 | FIXED | `utils/estimate.py` detects CPU/RAM/GPU (nvidia-smi/torch), recommends a Whisper model, estimates stage times/disk/LLM calls. New `GET /api/estimate` + project estimate endpoint; home estimate card with test-range buttons (5/10/30/full). Test-range STT now filters chunks by start time via `chunks_in_range()`, covered by unit tests. |
| G6 | PARTIAL | Language chips use Khmer labels and `short_drama` style everywhere. `POST /projects/{id}/detect-language` and auto-detection after audio extraction (sampled 20s windows + weighted vote) are wired. `jobs.py` pauses with `LANGUAGE_CONFIRM`; the processing page lists detected language with confirm buttons and `POST /confirm-language` resumes. Still not exercised with real Whisper audio. |
| G7 | PARTIAL | Non-dialogue heuristics added (`classify_non_dialogue`: music markers, too short, no CJK/alnum for zh/yue/auto, repeated ≥3) and persisted in `segments.non_dialogue`/`dialogue_reason`; translate/refine/TTS/verify/SRT/VTT skip them and editor rows are dimmed. Blackdetect/silencedetect/chapter boundary detection and yt-dlp reference captions are **not implemented**; `projects.scene_boundaries` exists but is unused. |
| G8 | PARTIAL | Increased key home/settings/processing labels and many home-page size bumps; the remaining faux-video mock still contains some 9–10px English-only micro-labels. |
| G9 | PARTIAL | Replaced main English-only labels with Khmer inline. A full `km.json`/`en.json` i18n system + KM/EN toggle is **not implemented**. |
| G10 | FIXED | Settings “Test connection” makes a real provider call (`POST /api/settings/test`) and shows model, latency, error kind and Khmer message. Demo never reports live. Added Gemini key + Ollama install/run help. |
| G11 | FIXED | Sidebar setup card lists failing checks with `fix_km`/`fix_cmd`; backend-offline command is shown; the header engine badge opens an inline setup panel with Re-check, closes on outside click, and links to `/settings?setup=1`. |
| G12 | FIXED | LLM layer: typed `LLMError`, 429/Retry-After handling, exponential backoff + jitter, token-bucket rate limiter, on-disk cache, JSON repair, real `test_connection()`. Pipeline pauses with `LLM_QUOTA`/`LLM_MISSING` instead of falling back silently. |
| G13 | PARTIAL | Removed fake “3 done + running” pipeline state and “Live” labels (now “ផ្ទាល់”/“សាកសួរ” and model/preview); added `scroll-padding-top` and a more opaque sticky header. Not Playwright-verified. |

## Files changed

Backend:
- `backend/main.py` — health/staged requirements, create/start/resume/continue/estimate/detect-language/confirm-language, coverage fix, export gating, fractional `subtitle_region`.
- `backend/jobs.py` — stage-level resume, `LANGUAGE_CONFIRM`/`LLM_MISSING`/`LLM_QUOTA` pauses, reset/continue.
- `backend/db.py` — project columns (`language_confirmed`, `scene_boundaries`), segment columns (`non_dialogue`, `dialogue_reason`) + migrations, LLM rate/cache settings.
- `backend/providers/llm.py`, `llm_gemini.py`, `llm_claude.py`, `llm_ollama.py`, `llm_errors.py` — retry/limiter/cache/typed errors/real test.
- `backend/utils/title.py`, `backend/utils/estimate.py` — new.
- `backend/pipeline/stt.py` — `classify_non_dialogue()`, persisted non-dialogue rows/flags, `chunks_in_range()`.
- `backend/pipeline/ingest.py` — sampled auto language detection, stores weighted vote.
- `backend/pipeline/translate.py`, `refine.py`, `tts.py`, `verify.py` — skip non-dialogue; coverage/export count spoken lines only.
- `backend/utils/audio.py` — SRT/VTT omit non-dialogue and empty lines.
- `backend/pipeline/demo_data.py` — Khmer-first languages, `short_drama`.
- `backend/tests/test_units.py` — 19 offline unittest cases.

Frontend:
- `frontend/app/page.tsx` — title cleaner/counter, Khmer chips, estimate card, test-range buttons, hard-sub toggle, LLM notice, stage preview, toasts with actions, typography bumps.
- `frontend/app/settings/page.tsx` — real test, masked-key badges, rate/cache controls, setup help.
- `frontend/components/AppShell.tsx` — setup panel with Re-check and outside-click close, honest engine state, opaque header.
- `frontend/components/ToastProvider.tsx` — persistent errors, actions, copy details.
- `frontend/components/editor/SegmentList.tsx` — dim non-dialogue rows + reason chip.
- `frontend/lib/types.ts`, `api.ts`, `title.ts`, `utils.ts` — new types/calls/helpers, paused status, confirm-language.
- `frontend/app/projects/[id]/processing/page.tsx` — paused banner, language confirmation UI, Khmer Live/Polling labels.
- `frontend/app/projects/[id]/export/page.tsx` — placement, cover mode, draggable 16:9 region preview.
- `frontend/app/globals.css` — scroll padding, eyebrow size/letter-spacing.

Docs:
- `docs/AUDIT.md` — G1–G13 evidence table (appended earlier).
- `docs/CHANGES.md` — this report.

## Verification actually run

```
python -m compileall -q backend              -> COMPILE OK (exit 0)
python -c "import main; ..."                 -> IMPORT OK, 38 routes, confirm-language present
python -c "import db; db.init_db()"          -> MIGRATE OK on existing data DB
python -m unittest discover -s tests -v      -> 19 tests OK
npm run typecheck                            -> passed
npm run build                                -> passed (Next.js 14.2.35)
GET  /api/health                             -> 200, can_start=true, llm_blocker=llm
GET  /api/meta                               -> 200, 4 languages
GET  /api/settings                           -> 200, key masked
POST /api/settings/test (ollama)             -> ok=false, error_kind=network (real call, first pass)
POST /api/projects (upload, junk title)      -> 200, cleaned title, hard_subtitles=1 (first pass)
POST /api/projects/{id}/detect-language      -> ok=false + Khmer "no audio yet" note (first pass)
Frontend /, /settings, /projects             -> 200 / 200 / 200 (first pass)
```

## Not run / honest limitations

- No complete audio pipeline run: no real Whisper transcription, LLM translation, or hard-subtitled MP4 render (no Ollama/key, and a long run is outside the budget). The new language-confirm pause and non-dialogue flags are unit-tested but not end-to-end tested.
- No Playwright/browser interaction test. The draggable export region and setup dropdown were typechecked/built, not clicked in a browser.
- G7: blackdetect/silencedetect/chapter boundary detection and reference captions are not implemented; non-dialogue detection is heuristic.
- G8/G9 are partial: typography is improved on key screens, but there is no full i18n file/toggle.
- Export cover-region placement is only as good as the stored/dragged region; with no region it still falls back to bottom 18%.

## Previous rounds (summary)

- 2026-11-06 (F1–F13): health/preflight, ingest hardening, SSE reconnect + polling, Khmer error guides, `h:mm:ss`, setup badge, disk preflight.
- Earlier smoke tests: demo create → start → ready → export SRT/VTT/ZIP; frontend `/`, `/projects`, `/settings` HTTP 200.

## 2026-11-12 — usability and reliability pass

- Added a project README with Windows setup, launch, provider configuration, and troubleshooting requirements.
- Replaced the fixed-delay launcher with a preflighted launcher that checks Python packages and Node.js, builds when needed, waits for both services to respond, opens the app only when ready, and writes separate runtime/error logs to `run-logs/`.
- Launcher readiness uses the lightweight metadata route; the full health route performs slower capability checks and could time out on a cold start.
- Isolated API regression tests in a temporary SQLite database so the suite cannot write into or delete a user's actual projects.
- Verification: `python -m compileall -q .`; backend unittest suite (23 tests); frontend typecheck; Next.js production build; launcher PowerShell syntax and dependency checks.
- Limitations: a complete Whisper → translation → TTS → MP4 export still depends on the user's configured model/API and FFmpeg environment. Browser interaction testing was not available in this pass.

## 2026-11-12 — per-project storage destination

- Added a drive selector after URL preview, with free-space details and a recommended non-system drive.
- URL downloads, proxies, audio, generated voices, previews, and exports now use the selected drive. Existing projects and projects without a selected drive continue using the original `data` folder.
- The media endpoint resolves files from each project's saved storage root, and project start preflight checks the selected drive. Download preflight still compares known source size against available space.
- Lowered the baseline free-space requirement to 1 GB so the available secondary drives on this machine can be selected; larger sources may need more.
- Verification: backend compile, 25 unit tests, Ruff, frontend typecheck/build, drive-list and health API smoke checks.

## 2026-11-12 — long-video duration detection

- The bundled FFmpeg executable exists, but the app had no FFprobe executable. The fallback ran FFmpeg through the entire file and parsed progress output, which could time out on a two-hour URL download and incorrectly report FFmpeg missing.
- Duration probing now reads the container header without decoding the full video, and URL projects fall back to the duration yt-dlp already returned during preview.
- Verification against the user's downloaded 2:01:54 MP4 returned 7,314.25 seconds; backend tests, compilation, and Ruff passed.

## 2026-11-13 — waveform persistence during ingest

- Fixed SQLite updates for JSON-valued project fields (`waveform`, `scene_boundaries`, and `stage_states`). Waveform extraction returns a Python list, which previously caused `Error binding parameter 1: type 'list' is not supported` after long-video audio extraction.
- Added a regression test that saves and reloads those JSON fields. Backend compile, 29 unit tests, and Ruff pass.

## 2026-11-13 — STT decoder and resume reliability

- Faster Whisper now receives FFmpeg-decoded 16 kHz float audio arrays, avoiding PyAV's incompatible `metadata_errors` file-open argument.
- Resume, continue, and language-confirm handlers now run on the event loop before scheduling background jobs.
- Automatic CUDA selection retries with a single-thread CPU model when CUDA is unavailable; memory-constrained systems use a locally cached tiny model only, without silently downloading it.
- Windows NVIDIA runtime DLL folders are registered before CTranslate2 loads. Optional CUDA 12.5/cuDNN 9 packages are documented separately because installation requires substantial temporary disk space.
- Verification: backend compile, 29 unit tests, FFmpeg audio decode smoke check, and a 12-second Faster Whisper GPU transcription.
