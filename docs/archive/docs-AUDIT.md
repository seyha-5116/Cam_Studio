# KhmerDub Studio — Audit (Step 0)

Date: 2026-11-05
Scope: full repository audit before changes. Evidence is `path:line`.

## Stack

| Layer | Technology | Evidence |
|---|---|---|
| Frontend | Next.js 14.2.35 (App Router), React 18, TypeScript, Tailwind 3.4, Zustand 4 | `frontend/package.json:11-27` |
| Backend | FastAPI + Uvicorn, SQLite (stdlib `sqlite3`), edge-tts, httpx | `backend/requirements.txt:1-6`, `backend/main.py:12-36` |
| Media | FFmpeg/ffprobe (optional, detected at runtime), yt-dlp (not originally a dependency) | `backend/main.py:102-104`, `backend/pipeline/ingest.py:16-40` |
| Deploy | Local only: `next start -p 3000` + `uvicorn :8000`; `start.cmd` | `frontend/package.json:8`, `start.cmd` |

## Folder map

```
backend/
  main.py              FastAPI app, all REST endpoints
  db.py                SQLite schema + data access
  jobs.py              in-process background pipeline runner
  pipeline/            ingest, separate, stt, diarize, translate, refine, tts, style, timing, render
  providers/           llm (gemini/claude/ollama), tts (edge/mms)
  utils/audio.py       demo tone, SRT/VTT writers
frontend/
  app/                 routes: /, /projects, /projects/[id]/{processing,casting,editor,export}, /settings
  components/          AppShell, upload, editor (Timeline/SegmentList/Inspector), providers
  lib/                 api client, types, meta fallback, utils
  stores/              useEditorStore (zustand)
data/                  SQLite DB + per-project media (served at /media)
```

## Where mock/demo data comes from

- Demo script (14 Chinese/Khmer lines): `backend/pipeline/demo_data.py:23-38`.
- Timeline/timings synthesized from that script: `backend/pipeline/base.py:44-67`.
- STT ignores real audio and inserts the demo script: `backend/pipeline/stt.py:11-33`.
- Translation falls back to the demo script when no LLM: `backend/pipeline/translate.py:47-49`.
- Refine fallback is string substitution: `backend/pipeline/base.py:78-96`.
- Ingest does not download/analyze; it only probes duration: `backend/pipeline/ingest.py:43-62`.
- Example line rendered in the landing page: `frontend/app/page.tsx:369`.
- Demo TTS is a generated sine-ish tone: `backend/utils/audio.py:8-45`, `backend/pipeline/tts.py:40-42`.
- URL projects get a generic title: `backend/main.py:157`.

## API endpoints — real vs stubbed

| Endpoint | Status | Notes |
|---|---|---|
| `GET /api/health` | Partial | Detects ffmpeg binary + edge-tts import, not actual reachability; no yt-dlp/whisper/model checks (`main.py:106-117`) |
| `GET /api/meta` | Real | Static metadata (`main.py:120-129`) |
| `GET/POST/DELETE /api/projects` | Partial | Upload/URL accepted, but URL is never downloaded and no metadata is fetched (`main.py:141-204`) |
| `POST /api/projects/{id}/start` | Stubbed | Runs demo pipeline (`main.py:207-214`, `jobs.py:44-133`) |
| `GET /api/projects/{id}/events` | Real | SSE polling DB every 0.55s (`main.py:225-260`) |
| Segments patch/refine/TTS | Partial | Real DB writes; refine/TTS fall back to demo behavior (`main.py:280-366`) |
| Speakers preview | Partial | Real edge-tts call, demo tone fallback (`main.py:392-421`) |
| Glossary | Real | CRUD in SQLite (`main.py:436-448`) |
| Export | Partial | SRT/VTT/ZIP real; MP4 render needs ffmpeg (`main.py:471-625`) |
| Settings | Real | Saved in SQLite, keys returned to the frontend in plaintext (`main.py:643-669`) |

## KNOWN PROBLEMS — verification

### P1 — Demo mode / pasted URL is not analyzed — CONFIRMED
- Demo scene hard-coded: `backend/pipeline/demo_data.py:23-38`.
- STT inserts the demo scene instead of transcribing: `backend/pipeline/stt.py:11-33`.
- Translation ignores the real transcript unless an LLM is configured: `backend/pipeline/translate.py:47-49`.
- URL source only stores the string; no download: `backend/main.py:141-187`.
- Sidebar literally reports "Demo mode": `frontend/components/AppShell.tsx:80`.

### P2 — Header "API connected" contradicts sidebar "Demo mode" — CONFIRMED
- Header uses `offline` only: `frontend/components/AppShell.tsx:188`.
- Sidebar uses `llm_live`: `frontend/components/AppShell.tsx:76-80`.
- Both are independent client states fed by one health call but rendered with different logic.

### P3 — No real video player / subtitle overlay — CONFIRMED
- No `<video>` element anywhere in the repo (repo-wide search: 0 matches).
- Editor renders only `Timeline` + text list: `frontend/app/projects/[id]/editor/page.tsx:332-406`.
- Timeline plays only per-segment audio: `frontend/components/editor/Timeline.tsx:54-86`.

### P4 — Generic project title / no metadata — CONFIRMED
- Fallback title "វីដេអូពី URL": `backend/main.py:157`.
- URL path never calls yt-dlp or stores title/duration/thumbnail: `backend/main.py:165-187`.
- Project card can show thumbnail URL but nothing produces one: `backend/main.py:72-77`.

### P5 — Nothing for 2-hour videos (no chunking/resume/virtualization) — CONFIRMED
- No chunk table or chunk status in schema: `backend/db.py:44-112`.
- Background tasks live only in memory, lost on restart: `backend/jobs.py:21-22`.
- Segment list renders every row: `frontend/components/editor/SegmentList.tsx:43-171`.
- Timeline maps every segment: `frontend/components/editor/Timeline.tsx:150-180`.
- No `virtual` usage in frontend (repo-wide search: 0 matches).

### P6 — Literal Khmer translation, no verification — CONFIRMED
- Translation prompt is a single batch, no context/relationship/genre: `backend/pipeline/translate.py:17-21, 36-45`.
- Refine prompt has no back-translation or verification: `backend/pipeline/refine.py:12-18`.
- No coverage/back-translation endpoint anywhere (search: `coverage` 0 matches in backend).
- With no LLM, the output is the authored demo text: `backend/pipeline/translate.py:48-49`.

### P7 — Khmer text 10–11px in pills/steps/labels — CONFIRMED
- CSS font sizes down to 0.66rem/0.68rem/0.72rem/0.78rem: `frontend/app/globals.css:202,270,297,325`.
- Tailwind 9–10px text in navigation/labels: `frontend/components/AppShell.tsx:133,138,148,153`; `frontend/components/editor/SegmentList.tsx:86,97,112`.
- Breadcrumb/eyebrow also 9px: `frontend/components/AppShell.tsx:133,176`.

### P8 — Many English-only labels — CONFIRMED
- "Workspace", "Timeline Editor", "Voice Casting", "Khmer Refine": `frontend/components/AppShell.tsx:133,142,147,152`.
- "Editor", "Auto-save", "Refined", "Draft", "Locked", "Timeline": `editor/page.tsx:277,326`; `SegmentList.tsx:101-108`; `Timeline.tsx:108`.
- No i18n dictionary/provider exists (search for `i18n`/`km.json`: 0 matches).

### P9 — "Pro" badge on Khmer Refine — CONFIRMED
- Gold "Pro" chip: `frontend/components/AppShell.tsx:150-154`.

### P10 — Stray floating circle near top-center — CONFIRMED
- Global cursor glow renders a halo + dot + ring: `frontend/components/CursorGlow.tsx:92-108`.
- Mounted globally: `frontend/components/Providers.tsx:12`.
- CSS custom cursor hides the native pointer: `frontend/app/globals.css:457-501`.
- The 420px halo uses `mix-blend-mode: screen`, which can look like a floating bubble over the editor.

### P11 — Row action buttons clipped at right edge — CONFIRMED (layout)
- Row breakpoints: `segment-list` row is `flex gap-3` with a non-wrapping 4-button column: `frontend/components/editor/SegmentList.tsx:59,131-167`.
- No `flex-wrap`, `min-w`, or overflow fallback on the action column; on narrow editor columns it can overflow/clip inside `.panel { overflow: hidden }` (`globals.css:93-99`, `SegmentList.tsx:33`).

### P12 — Two nested vertical scrollbars — CONFIRMED (needs runtime repro)
- The app shell is a page-level scroll (`body`), and modals add their own scroll container: `frontend/components/Modal.tsx:72`.
- The editor's two columns have no shared height/scroll strategy (`editor/page.tsx:373-405`), so inner panels can outgrow the viewport and produce a second scrollbar depending on window size. No single-scroll rule is documented or enforced.

### P13 — Timeline blocks show only numbers — CONFIRMED
- Block label is only the index: `frontend/components/editor/Timeline.tsx:175-177`.
- Text/speaker only exist in the `title` tooltip: `Timeline.tsx:163-165`.
- No waveform/peak data anywhere (search for `waveform`/`peaks`: 0 matches).

## Proposed fix plan (implementation order)

### Group A — real pipeline
1. `config.py` + capability detection; DEMO seed only when `DEMO=1`.
2. `providers/media.py`: yt-dlp metadata/preview/download, ffprobe duration, ffmpeg proxy + faststart, thumbnail, waveform peaks, sprite.
3. Real `/api/health` with per-service status and caching.
4. `POST /api/ingest/preview` + rights flag; real title/duration/thumbnail; reject live/playlist/DRM/oversize.
5. DB migrations: `chunks`, `stage_runs`/job state, `segment_versions`, `flags`; resume logic in `jobs.py`.
6. STT provider (faster-whisper, VAD), chunk split/merge/dedup, global timestamps; diarization optional.
7. Translation passes: glossary extraction, batched translation with context, native refine, back-translation verify, coverage report; block export below 100% unless override.
8. TTS duration fit + flag `too_long`; export with ducking and libass burn-in.

### Group B — editor
1. Video player + subtitle overlay, seek/sync, dub audio scheduling.
2. Virtualized segment list + timeline, waveform, speaker lanes, text preview, zoom/pan/minimap.
3. Filters, undo/redo, shortcuts, speaker casting cards.

### Group C — UI/UX (P7–P13)
1. Typography tokens: Khmer >= 14px, body 15–16px, line-height >= 1.7, no tracking/uppercase for Khmer; self-hosted fonts.
2. i18n `km.json` (default) + `en.json`, KM|EN toggle, no hard-coded English.
3. Remove Pro/paywall; delete `CursorGlow`; fix row overflow and nested scrolls.
4. Empty/loading/error states everywhere; themes; contrast.

### Group D — quality gates
Unit tests (chunk merge/offsets/dedup/SRT/coverage/JSON repair), 60s integration test, Playwright e2e, 2h synthetic resume test, typecheck/lint/build, README/.env.example/CHANGES.md.

## Environment findings (this machine)

- Python 3.12.5; `fastapi`, `uvicorn`, `edge_tts`, `httpx` installed.
- `yt-dlp` 2026.10.26 installed during this audit.
- `ffmpeg`/`ffprobe`: NOT installed (winget install attempt timed out; no binary on PATH).
- `faster-whisper`, `torch`, `pyannote`, `librosa`, `soundfile`: NOT installed.
- Consequence: the real path can be implemented but cannot be fully executed here until FFmpeg + a Whisper model are installed. Every missing dependency must surface a clear Khmer error instead of silently using demo data.

## 2026-11-06 round 3 — G1–G13 on the "New project" page

Evidence collected before any change. Every item below was reproduced in the current source.

| ID | Status | Evidence |
|---|---|---|
| G1 | CONFIRMED | LLM is in the hard-required list: `backend/main.py:232-237`; `/start` returns 409 when it fails: `backend/main.py:410-423`. Home always calls `startProject` immediately: `frontend/app/page.tsx:150-153`. |
| G2 | CONFIRMED | Toasts auto-dismiss in 4.8 s for every kind, have no action button and no copy-details: `frontend/components/ToastProvider.tsx:43-49`. Start has no staged pre-check UI: `frontend/app/page.tsx:138-162`. |
| G3 | CONFIRMED | No hard-subtitle flag in schema (`backend/db.py:41-59`), create form or export options: `backend/main.py:748-755`; export only burns SRT: `backend/main.py:807-818`. |
| G4 | CONFIRMED | Platform title is used verbatim: `backend/main.py:343`; no cleaner exists anywhere. |
| G5 | CONFIRMED | No estimate/test-range endpoint or UI: `/api/projects` handlers `backend/main.py:296-385`; home page has no estimate card. |
| G6 | CONFIRMED | Language chips render English short codes `ZH/YUE/AUTO`: `frontend/app/page.tsx:502-516`, `backend/pipeline/demo_data.py:88-92`. Styles list has no "short drama/romance": `backend/pipeline/demo_data.py:80-86`. |
| G7 | CONFIRMED | No blackdetect/silencedetect/chapters/VAD non-dialogue handling: repo search for `blackdetect`/`silencedetect` = 0. |
| G8 | CONFIRMED | Small text: `frontend/app/page.tsx:182,210-211,241-245,358,459,606,622` (`text-[9px]`…`[11px]`); global step/label sizes `frontend/app/globals.css:305-333`. |
| G9 | CONFIRMED | English-only strings: "New project" `page.tsx:330`, "Live pipeline" `:241`, "Recent" `:668`, "Khmer refine" `:636`; "System" `settings/page.tsx:195`. |
| G10 | CONFIRMED | "Test connection" only re-reads advanced values, no real provider call and no latency/error kind: `frontend/app/settings/page.tsx:157-176`; no free-key help box. |
| G11 | CONFIRMED | "needs setup" badge is a link to Settings, no inline panel listing failing checks: `frontend/components/AppShell.tsx:196-210`. |
| G12 | CONFIRMED | LLM layer swallows all errors, has no 429/Retry-After handling, no jitter, no rate limiter, no cache: `backend/providers/llm.py:29-51`, providers catch `Exception` and return `None` (`llm_gemini.py:30-31`). |
| G13 | CONFIRMED | Pre-start preview fakes progress (3 done + running): `frontend/app/page.tsx:43-49,602-627`; no `scroll-padding-top` in `globals.css`; header is always translucent `bg-[#06080b]/70` (`AppShell.tsx:182`). |

## 2026-11-06 re-verification (F1-F13)

- F1 CONFIRMED/FIXED: exact FFmpeg path passed to yt-dlp; no-merge MP4 fallback (ackend/providers/media.py:246-270).
- F2 CONFIRMED/FIXED: real health checks + 409 preflight (ackend/main.py:150-250).
- F3 CONFIRMED/FIXED: single state-derived badge/ring (rontend/app/projects/[id]/processing/page.tsx).
- F4 PARTIAL: retry re-runs preflight; stage-level resume incomplete.
- F5 CONFIRMED/FIXED: Khmer error guide + raw log copy.
- F6 CONFIRMED/FIXED: h:mm:ss formatter (rontend/lib/utils.ts).
- F7 PARTIAL: ជំហាន X/Y; chunk counter missing.
- F8 NOT COMPLETE: speed/ETA not streamed.
- F9 NOT COMPLETE: language confirmation before STT missing.
- F10 CONFIRMED/FIXED: SSE backoff + polling fallback.
- F11 PARTIAL: setup badge links to Settings; inline panel missing.
- F12 PARTIAL: processing step list fixed; other pages remain small.
- F13 CONFIRMED/FIXED: 3x disk preflight (ackend/pipeline/ingest.py).


## 2026-11-09 follow-up verification (G1-G13)

Second implementation pass. Verification commands: `python -m compileall -q backend` (exit 0), `python -m unittest discover -s tests -v` (19 OK), `npm run typecheck` (clean), `npm run build` (clean), backend import (38 routes), `db.init_db()` migration on existing DB, and `GET /api/health`, `/api/meta`, `/api/settings` via `TestClient` (200). No real Whisper/LLM/FFmpeg render was run.

| ID | State | Evidence |
|---|---|---|
| G1 | FIXED | LLM remains separate from start blockers; `jobs.py` pauses instead of 409. Health returns `can_start=true` with `llm_blocker=llm`. |
| G2 | FIXED | Persistent error/info toasts with actions/copy (first pass), unchanged. |
| G3 | FIXED (UI) | Export preview has a draggable 16:9 cover box (`frontend/app/projects/[id]/export/page.tsx:127,512,539`) and sends fractions (`:174`); backend accepts fractional regions (`backend/main.py:1012`). Render not executed. |
| G4 | FIXED | Title cleaner + unit tests. |
| G5 | FIXED | Estimate endpoint + home card; test-range STT restricts chunks by start (`backend/pipeline/stt.py:56`) with tests. |
| G6 | PARTIAL | Auto detect after audio extraction (`backend/pipeline/ingest.py:110,119`), pause reason `LANGUAGE_CONFIRM` (`backend/jobs.py:198`), confirm endpoint (`backend/main.py:603`), UI confirm (`frontend/app/projects/[id]/processing/page.tsx:365,368`). Not run with real audio. |
| G7 | PARTIAL | `classify_non_dialogue` (`backend/pipeline/stt.py:21`) persists row+flag (`:193,209,219,226`); stages and subtitles skip non-dialogue; editor dims rows (`frontend/components/editor/SegmentList.tsx:71,124`). Boundaries/reference captions still absent. |
| G8 | PARTIAL | Key labels enlarged; a few 9-10px mock labels remain. |
| G9 | PARTIAL | Inline Khmer labels; no km/en JSON or toggle. |
| G10 | FIXED | Real settings test with latency/error kind (first pass). |
| G11 | FIXED | Header setup panel with Re-check and outside-click close (`frontend/components/AppShell.tsx:68,105-115,278-294`). |
| G12 | FIXED | Typed LLM errors, retry/limiter/cache (first pass, not re-run against provider). |
| G13 | PARTIAL | Honest pre-start state and Khmer Live/Polling labels; no Playwright test. |
