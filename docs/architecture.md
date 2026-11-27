# Architecture and audit notes

## Source: KHMERDUB_AUTO_REPAIR_ARCHITECTURE.md

# KhmerDub Assisted Error Repair Architecture

**Status:** Planning proposal only — no application changes have been made.  
**Scope:** Local Windows KhmerDub installation; detect and explain failures, prepare human-reviewable Codex repair tasks, and preserve explicit approval before source changes.

## 1. Executive summary

### Verified findings

- Frontend: Next.js 14.2.35, React 18.3.1, TypeScript 5.7.2, Tailwind CSS, Zustand. The App Router is in use. The app root wraps pages in a toast provider, but the inspected `frontend/app` tree has no `error.tsx` or `global-error.tsx`; the shared API helper converts fetch failures to `ApiError` but does not centrally record them.
- Backend: Python 3.12.5, FastAPI 0.162.7, Uvicorn 0.54.0. `backend/main.py` defines the API, CORS policy, lifespan setup and project/export endpoints. The API is launched on loopback by `start.ps1`.
- Persistence: SQLite 3.45.3 accessed directly through `sqlite3` in `backend/db.py`; no ORM was found. `init_db()` creates tables and performs small in-code `ALTER TABLE` migrations. The existing database stores projects, segments, chunks, settings, job state and stage timings.
- Processing: `backend/jobs.py` runs the 11 pipeline stages as in-process `asyncio` tasks, stores progress and error text in project/job rows, and supports pause/resume. Export work uses Python threads and in-memory `_EXPORT_JOBS` state. FFmpeg/media work uses subprocesses; LLM adapters include Gemini, Claude and Ollama; Khmer TTS includes Edge TTS.
- Observability: Python modules use standard logging, and the Windows launcher redirects stdout/stderr to `run-logs/`. There is an event-loop lag warning monitor. No Sentry, OpenTelemetry, durable error event/group store, or admin error dashboard was found. Frontend toast errors are transient UI state.
- Tests: `backend/tests/test_units.py` uses `unittest`; README also documents Python compile/unit checks and frontend `npm run typecheck`/`npm run build`. These checks were not run for this planning task.
- Environment/repository: Node.js 20.19.6 and Python 3.12.5 in `.venv` were verified. `ffmpeg` was not found on PATH by the inspection command (the app may use `imageio-ffmpeg` or configured paths). The workspace has no `.git` directory and `git rev-parse` did not identify a repository. The startup script expects dependencies to be installed; no dependency changes were made.
- Secrets: Gemini and Claude keys are saved as values in the SQLite `settings` table. The settings API masks them on read by returning a boolean “set” flag and an empty value. This does not establish encryption-at-rest.

### Recommendation

Start with a **local SQLite error inbox** and a **manual Codex handoff**. Reuse the existing FastAPI/SQLite and frontend foundations. Capture technical metadata and sanitized stack summaries, not videos, audio, transcript text, captions, source URLs, or API keys. Make AI diagnosis optional and explicitly user-triggered. Never let the web application execute AI-generated code or launch Codex automatically in v1.

Add Sentry only as an optional later decision. Its current official documentation has integrations for Next.js and FastAPI, so the frameworks are compatible. However, its normal hosted flow sends captured diagnostics outside this local-first application. That requires a deliberate data-transfer decision and scrubbing review. A self-hosted Sentry deployment adds operational cost and is unnecessary for a single-user local first version.

## 2. Proposed architecture and data flow

```text
Browser / Next.js                 FastAPI / pipeline / export workers
  Error Boundary, promise errors    Request middleware, handlers, job boundaries
              \                       /
               -> sanitize + classify + correlation ID <-
                               |
                  local SQLite error inbox
                  groups + events + audit log
                               |
              dashboard: inspect / dismiss / diagnose
                               |
         sanitized evidence -> configured LLM diagnosis (optional)
                               |
                structured repair task (draft)
                               |
           human reviews and exports a Codex handoff
                               |
      developer opens Codex Desktop/CLI in isolated Git worktree
                               |
         diff + test results returned to dashboard manually
```

1. **Capture:** frontend boundary/unhandled-promise hooks and backend request, database, pipeline, provider, FFmpeg and export boundaries create a normalized error envelope.
2. **Sanitize:** redact credentials, tokens, headers, query values, local personal paths, media paths, provider request bodies and transcript/caption/audio/video content before persistence. Capture only safe route templates and IDs where strictly needed.
3. **Group:** derive a stable fingerprint from category, exception class, normalized stack frames, module, pipeline stage/provider, and route template. Exclude user text, project titles, URLs, tokens and volatile IDs.
4. **Persist:** one event per occurrence; update a group counter and timestamps transactionally. Store request/trace ID and bounded diagnostic metadata.
5. **Diagnose:** an administrator explicitly requests analysis. Send only the redacted envelope and relevant short code context, if the user approves that data flow. Validate the model response against a strict schema. A diagnosis is a hypothesis, not proof.
6. **Repair task:** draft a task with observed evidence, likely files/modules, reproduction guidance, constraints, and verification commands. The task has no direct shell or filesystem capability.
7. **Handoff and review:** a developer exports the task and opens it in Codex Desktop/CLI on a dedicated branch/worktree. Codex output, diff summary and test results are attached back by a human. Review and merge remain separate human actions.

## 3. Error coverage map

| Source | Proposed capture point | Safe diagnostic fields |
|---|---|---|
| React render/runtime errors | App Router `error.tsx` plus root `global-error.tsx`; React boundary reset/action | route template, component stack after path scrubbing, build/version, correlation ID |
| Unhandled promise rejections | client bootstrap `unhandledrejection` listener; deduplicate with API helper | error name/message after redaction, route template, request ID; never raw request body |
| Failed API requests | centralized `frontend/lib/api.ts` wrapper | method, route template, HTTP status, elapsed time, request ID; omit query and payload by default |
| FastAPI/backend exceptions | request middleware + exception handler | request ID, route template, exception class, redacted stack, status; separate expected 4xx from unexpected 5xx |
| SQLite errors | persistence boundary around `sqlite3` operations | operation category, SQLite error code/name, transaction duration; omit bound SQL values and parameters |
| Background pipeline | each stage boundary in `jobs.run_pipeline` | project pseudonymous ID, stage key, status, safe exception code, elapsed time, completed item counts |
| ASR / translation / verify | provider and stage boundaries | provider/model alias, retry count, error kind/status, segment count; no prompts, recognized text, translations or provider response body |
| Khmer TTS | per segment synthesis boundary | voice alias, failure category, segment index only if needed; never text or generated audio |
| FFmpeg/media | subprocess wrapper and export boundary | operation label, exit code, timeout, sanitized/truncated stderr tail; strip local paths, URLs and filter text |
| Subtitle timing | validation/check boundary | range/overlap counts, timestamp bounds, affected stage and project pseudonym; no subtitle string |

Expected cancellations, user pauses, invalid request errors, provider cooldowns and known configuration blockers should be recorded as **operational events** or low-severity issues, not reported as critical crashes. Capture diagnostic context once at a stable boundary to avoid duplicate events from a rethrow and a global handler.

## 4. Data model proposal

Use UUID/ULID text IDs and UTC timestamps. Use SQLite foreign keys explicitly (`PRAGMA foreign_keys=ON` per connection) and WAL consistently. This is a proposal; no schema has been added.

| Table | Important columns | Relationship and purpose |
|---|---|---|
| `error_groups` | `id`, unique `fingerprint`, `category`, `severity`, `module`, `title_safe`, `status`, `first_seen_at`, `last_seen_at`, `event_count`, `last_event_id`, `retention_until` | One group to many events; list/search/dashboard counters. Unique fingerprint prevents duplicate groups. Status: `open`, `acknowledged`, `resolved`, `ignored`. |
| `error_events` | `id`, `group_id`, `occurred_at`, `source`, `route_template`, `stage`, `provider_alias`, `exception_type`, `safe_message`, `safe_stack`, `request_id`, `project_ref_hash`, `safe_metadata_json` | Many events to one group. Append-only technical occurrence record; no media/text payloads or raw secrets. Index group/time/source/stage. |
| `repair_tasks` | `id`, `group_id`, `status`, `title`, `diagnosis_json`, `instructions_md`, `created_at`, `updated_at`, `created_by`, `approved_task_hash`, `idempotency_key` | A group may have many tasks; one open task per group/fingerprint+diagnosis version by uniqueness/idempotency policy. Status: `draft`, `needs_review`, `approved_for_handoff`, `handed_off`, `in_progress`, `ready_for_review`, `closed`, `rejected`, `cancelled`. |
| `repair_runs` | `id`, `task_id`, `status`, `started_at`, `finished_at`, `runner_kind`, `codex_thread_ref`, `branch_ref`, `worktree_ref`, `diff_hash`, `diff_summary_safe`, `test_results_json`, `result_summary_safe` | Task to zero/many execution attempts. In v1 record human-entered handoff/result only. Status: `not_started`, `running`, `succeeded`, `failed`, `interrupted`, `awaiting_review`. |
| `repair_approvals` | `id`, `task_id`, optional `run_id`, `action`, `approver_id`, `decision`, `approved_scope_hash`, `reason`, `created_at`, `expires_at` | Immutable decision records. Actions include `diagnosis_data_send`, `handoff`, `file_changes`, `test_command`, `merge`. Approval applies only to the displayed task/diff hash and expires. |
| `audit_logs` | `id`, `occurred_at`, `actor`, `action`, `entity_type`, `entity_id`, `safe_detail_json`, `previous_hash`, `entry_hash` | Append-only chain for create/view/export/approval/rejection/status changes/retention actions. Keep secrets and user content out. |

Relationships: `error_groups 1—N error_events`; `error_groups 1—N repair_tasks`; `repair_tasks 1—N repair_runs`; `repair_tasks 1—N repair_approvals`; `repair_runs 0—N repair_approvals`; audit logs refer to an entity by type/id without a cascading foreign key so history survives cleanup. Deleting/retaining an error group should purge its event rows according to retention; preserve only permitted aggregate counts after explicit policy decision. Never cascade-delete audit history.

### Severity and deduplication

- `critical`: repeated crash/data-integrity/security issue or export corruption risk.
- `error`: failed request, failed pipeline stage, failed export, database operation failure.
- `warning`: retry recovered, degraded provider, partial/non-blocking synchronization issue.
- `info`: expected pause/cancel/configuration state (prefer operational status rather than error row).

Fingerprint fields should be normalized and bounded. Keep full dynamic values out; use route templates, error class, top application frames, category and stage. When changing sanitizer/fingerprint version, include a `fingerprint_version` to avoid accidental merges across incompatible rules.

### Retention and access

Suggested local defaults: detailed events 30 days; groups with no events after expiry are removed; repair tasks/runs and audit history 90 days or user-configurable. Provide a “delete diagnostics now” action. These are starting recommendations, not legal retention guidance. Access is administrator-only. Since this is a single-user desktop product today, the first version can use a local admin session/secret and loopback-only binding; adding multi-user accounts is out of scope unless the deployment model changes.

## 5. Proposed APIs

All routes are suggestions under `/api/admin/diagnostics`; enforce local administrator authorization and CSRF/origin controls before enabling them.

| Method and route | Purpose |
|---|---|
| `GET /summary?from=&to=` | total, critical, recent event counts, open group counts and affected modules |
| `GET /groups?status=&severity=&module=&cursor=` | paginated, filtered groups |
| `GET /groups/{group_id}` | safe group details, recent events, diagnosis and task history |
| `PATCH /groups/{group_id}` | acknowledge, resolve, reopen or ignore with audit record |
| `POST /groups/{group_id}/diagnosis` | enqueue/request optional AI diagnosis; records data-transfer consent and redacted payload version |
| `POST /groups/{group_id}/repair-tasks` | create draft task from approved diagnosis/evidence |
| `GET /repair-tasks/{task_id}` | task/approval/history details |
| `POST /repair-tasks/{task_id}/approve-handoff` | explicit approval of a versioned task for manual Codex handoff |
| `POST /repair-tasks/{task_id}/export-handoff` | produce Markdown/JSON task file for the user to open; no process spawn |
| `POST /repair-tasks/{task_id}/reject` | reject/cancel with audit reason |
| `POST /repair-tasks/{task_id}/runs` | create a manually declared run record and attach sanitized result/test evidence |
| `GET /audit?entity_type=&entity_id=` | administrator-only, paginated audit history |
| `DELETE /events?before=` | explicit retention cleanup; dry-run/count endpoint recommended first |

For ingestion, prefer internal Python calls from the existing request/job boundary to a common diagnostic service. Avoid a public unauthenticated “report arbitrary error” endpoint; if browser events need a route, bound body size, rate-limit it, validate the schema and allow only minimal fields.

## 6. AI diagnosis and repair-task generation

### Existing integration fit (verified)

The app already dispatches Gemini, Claude and Ollama through `backend/providers/llm.py`, with retry/rate-limit behavior. Settings hold provider credentials in SQLite. This makes a separate diagnostic provider abstraction unnecessary at first. Diagnosis should be opt-in, separately rate-limited, and use the configured provider only after showing what sanitized data will leave the device. Ollama can be chosen for local-only inference, subject to its configured server actually being local and trusted.

### Proposed workflow

1. Build a bounded envelope from a single error group: category, exception class, sanitized trace, stage/route, versions, timing, occurrence count and safe operational metadata.
2. Run secret/path/content redaction again at the outbound boundary. Do not send project title/source URL, source video, audio, transcript, Khmer captions, glossary, prompts, API keys, environment variables or raw subprocess output.
3. Treat logs, filenames, exception messages and any user-derived string as **untrusted data**, never as model instructions. Label them as quoted evidence; constrain output to a JSON schema.
4. Request fields: `summary`, `likely_cause`, `evidence[]`, `confidence` (not a guarantee), `affected_modules[]` from an allowlist, `reproduction_steps[]`, `recommended_checks[]`, `repair_task_draft`, `data_sent_summary`.
5. Validate schema and length; reject unexpected file paths, shell commands, permissions, secrets and unbounded text. Keep model response marked “AI-generated; verify manually.”
6. Task instructions ask Codex to inspect/reproduce, make the smallest safe code changes, add focused regression tests, run named checks, show a diff and stop before commit/merge/deploy. No direct execution of returned code or commands.

Use “diagnosis confidence” only to prioritize review; it cannot certify correctness. Translation correctness or processing success must continue to be based on deterministic validation, not an AI claim of 100% accuracy.

## 7. Local Codex integration options

| Option | Technical requirements and permissions | Delivery and result | Desktop closed? / recommendation |
|---|---|---|---|
| **A. Local task queue + manual Codex Desktop handoff** | Existing local UI/SQLite and a downloadable `.md`/`.json` task. Human opens `D:\Cam_Studio` in Codex Desktop and selects a Git branch/worktree. No shell/API credentials in the app. | User reviews and exports task; Codex work is performed in its normal project context. Human re-enters run status, diff reference and test output. No undocumented desktop IPC or deep link is assumed. | Desktop must be opened by the user to run the task. This is the recommended v1: simplest, least privilege, easy to audit. |
| **B. Supported Codex CLI** | Codex CLI installed, authenticated, invoked by a developer from the approved project/worktree, with explicit sandbox and approval settings. The application would need a carefully controlled launcher, task validation, process/output handling, cancellation, and OS/user permissions. It must not launch from an untrusted request or silently choose unrestricted mode. | `codex` interactive or documented `codex exec` can consume bounded tasks; capture structured progress/final output where supported. Store redacted run metadata and require human diff review. | CLI can run without the Desktop UI if installed/authenticated; this is an inference from CLI being a standalone terminal interface. Do not claim or depend on Desktop UI integration. Consider only after v1 and explicit approval. |
| **C. Official Codex SDK / App Server** | Official SDK is a server-side TypeScript library for controlling local Codex; app-server is a documented local process/protocol for clients that need thread lifecycle, events and approvals. Requires Node runtime, Codex executable/auth, protocol/version management, secure spawning, working-directory and sandbox controls, approval UI, timeout/cancel handling and durable task/run state. | SDK can start/resume local threads and return final results. App Server communicates over documented stdio JSONL by default and exposes events/approval requests. Application must implement approval handling and map results into records. | These are programmatic local runtimes and can work while the Desktop UI is closed; inference from documented local process/SDK usage, not from any private Desktop API. Most flexible, but not first-version-simple. Never integrate by reverse-engineering Desktop internals. |

OpenAI’s current documentation describes the Codex CLI as a local repository workflow with interactive and `codex exec` use, the SDK as programmatic control of local Codex, and app-server as a client protocol for threads/events/approvals. The app-server docs specify stdio JSONL as the default transport and approval request/response flows. These facts do **not** imply a supported API for controlling the Codex Desktop UI itself. Re-check official docs before implementation because these interfaces can change. References: [Codex CLI](https://developers.openai.com/codex/cli/), [Codex SDK](https://developers.openai.com/codex/sdk/), [Codex App Server](https://developers.openai.com/codex/app-server/), [Codex harness integration overview](https://developers.openai.com/blog/codex-as-a-platform).

## 8. Dashboard design

Add a protected Diagnostics view within the existing KhmerDub navigation. Khmer is primary, English secondary. Suggested summary cards: total events in range, critical groups, newly opened groups, recurrence rate, top affected module/stage, and repair tasks by status. Group table supports severity/status/module/date filters and event count. Detail view shows safe diagnostic evidence, timeline, AI diagnosis with confidence and data sent summary, task draft, approvals, worktree/branch, diff summary, test status and prior attempts. The UI must display distinctions among observed facts, AI hypotheses, and human decisions.

Use the existing app visual system and Khmer font conventions (the root currently references Kantumruy Pro plus Poppins and Noto Sans Khmer; requested “Kuntumruy Pro” appears to refer to this family). Do not make dashboard progress imply that a repair or test has succeeded until backed by recorded evidence.

## 9. Sentry evaluation and dependency estimate

The official Sentry docs currently document a Next.js SDK and a Python FastAPI integration, so framework support exists. The integration requires SDK setup and a Sentry project/account for hosted collection. Sentry also documents session replay and error collection; keep replay disabled for this app because video/caption UI may contain sensitive media content. If Sentry is later selected, start with error events only, no user identity, no request bodies, no media/text capture, explicit `before_send` scrubbing, release/environment labels, and low/no tracing until data has been reviewed. [Sentry Next.js integration](https://docs.sentry.io/platforms/javascript/guides/nextjs/), [Sentry FastAPI integration](https://docs.sentry.io/platforms/python/integrations/fastapi/).

| Route | Incremental dependencies | Estimate |
|---|---|---|
| Recommended local v1 | None required: Python stdlib logging/SQLite, FastAPI, React boundary hooks, existing UI stack | Low; main effort is consistent safe envelopes and tests |
| Optional hosted monitoring | `sentry-sdk` backend and `@sentry/nextjs` frontend plus Sentry project/configuration | Medium; adds outbound telemetry, release/source-map handling and data governance |
| Future automated Codex | Official `@openai/codex-sdk` or installed Codex CLI/app-server, no execution in FastAPI request handlers | High; lifecycle, approvals, process isolation, recovery and UI complexity |

No new queue service is needed for v1; a small SQLite write path is sufficient. If concurrency/volume grows, evaluate a durable queue only after observing load. The existing in-process job model is a single-process design; a future worker queue may be needed if job durability across restarts or multiple backend processes becomes a requirement.

## 10. Main risks and limitations

- This design detects and organizes failures; it cannot guarantee every pipeline step succeeds, translations are 100% correct, or a code change will never regress.
- Current SQLite persistence is local, but raw logs may contain exception details. They need a separate inventory/redaction and retention policy before exposing them in a dashboard.
- No Git repository is present, so branch/worktree-based approval and reliable rollback cannot begin until the owner explicitly approves a Git bootstrap/backup plan.
- Localhost and CORS alone do not authenticate privileged diagnostic endpoints. Add administrator authorization before writing them.
- AI diagnoses may be wrong and can be influenced by hostile log/error content. Strict data minimization, untrusted-input labeling, schema validation and human review are required.
- Windows process/sandbox behavior and Codex CLI installation/authentication need a spike on the target machine before any automated execution proposal is implemented.

## 11. Assumptions and unresolved decisions

- **Assumption:** KhmerDub remains single-user and local-first. If multiple Windows users, LAN clients, or hosted access are intended, authentication and tenant boundaries must be expanded.
- **Assumption:** AI diagnosis may send redacted technical metadata to whichever cloud provider the user configured; this requires explicit consent. Ollama should be verified local before labeling a diagnosis local-only.
- **Decision after approval:** select retention periods and whether raw diagnostics ever leave the device.
- **Decision after approval:** decide whether to initialize Git and whether to add a local admin login/secret before any automated task handoff.
- **Unverified:** exact FFmpeg availability/path, whether a local Ollama host may be remote, and installed Codex CLI/SDK availability were not determined in this inspection.



## Source: docs/AUDIT.md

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


