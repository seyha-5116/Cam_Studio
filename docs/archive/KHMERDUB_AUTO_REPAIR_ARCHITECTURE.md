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

