# Processing guide

## Source: README-PROCESSING.md

# KhmerDub — Processing Speed Upgrade: Install & Test Guide

## Install (ដំឡើង)

1. **Backup** `backend/` ចាស់របស់អ្នកជាមុនសិន។
2. **Install P0 package first** (`khmerdub-updated.zip`) បើ John មិនទាន់បានដំឡើងទេ — package នេះសាងសង់លើវា។
3. Copy everything under `backend/` in this package over your `backend/`:
   - `config.py`, `db.py`, `jobs.py`, `main.py`
   - `pipeline/ingest.py`, `separate.py`, `stt.py`, `chunker.py`, `diarize.py`, `translate.py`, `refine.py`, `verify.py`, `tts.py`, `timing.py`
   - `providers/media.py`, `stt.py`, `llm.py`, `llm_gemini.py`, `llm_claude.py`, `llm_ollama.py`
   - `tests/test_units.py` (optional — only for running tests)
4. Restart the backend (`start.cmd` ឬតាមរបៀបដែល John ធ្លាប់ប្រើ)។ មិនត្រូវការ install dependency ថ្មីទេ។
5. Verify quickly:
   ```
   python -m compileall backend\config.py backend\jobs.py backend\main.py backend\pipeline backend\providers
   ```

## Test (ធ្វើតេស្ត)

1. **Test clip ខ្លីជាមុនសិន:** ប្រើវីដេអូ 5–10 វិនាទី (test range) ដើម្បីផ្ទៀងផ្ទាត់ថាដំណើរការទាំង 11 ដំណាក់កាលឆ្លងដោយគ្មាន error។
2. **Compare timings:** យក project/video ដូចគ្នាដែល John ធ្លាប់ដំណើរការ (ឧ. វីដេអូដែល Ingest ជាប់ 2% និង Voice synthesis 1:03:43) ហើយប្រៀបធៀបពេលវេលាក្នុងមួយ stage ពីទំព័រ Processing (`GET /api/projects/{id}/timings`) មុន/ក្រោយ។
3. **អ្វីដែលត្រូវមើល:**
   - Ingest: progress ឡើងជាលំដាប់ (10 → 15 → 20 → 30 → 72 → 82 → 90 → 100%) ជំនួសឱ្យជាប់នៅ 2%។
   - TTS: លឿនជាងមុនគួរឱ្យកត់សម្គាល់ (concurrency 8 + semaphore លែងកាន់តាម normalisation)។
   - ដំណើរការឡើងវិញលើវីដេអូដូចគ្នា: Ingest និង Diarize លឿនជាងមុនខ្លាំង (cache reuse)។

## បើមាន rate-limit (Troubleshooting)

- **Edge TTS 429 / quota ញឹកញាប់:** កំណត់ env `TTS_CONCURRENCY=4` (ឬទាបជាង) ហើយ restart backend។ កុំកែក្នុងកូដ។
- **LLM rate-limit:** កំណត់ env `LLM_CONCURRENCY=2`។
- **Render មិនប្រើ NVENC:** ពិនិត្យថា `nvidia-smi` ឃើញ GPU ហើយ ffmpeg build មាន `h264_nvenc` (`ffmpeg -encoders | findstr nvenc`); បើមិនមាន កំណត់ `RENDER_HWACCEL=off` ដើម្បីប្រើ libx264 យ៉ាងច្បាស់។
- **Separation quality ធ្លាក់ចុះ:** ក្នុង `pipeline/separate.py` ត្រឡប់ balanced overlap ពី 0.1 ទៅ 0.25 វិញ។
- **បើមាន error ណាមួយ:** ផ្ញើ screenshot / អត្ថបទ error មក — កុំលុបឯកសារចាស់ដែលបាន backup។

## GPU vs CPU
- GPU (NVIDIA + CUDA + `requirements-gpu.txt` បានដំឡើង): STT ប្រើ `large-v3-turbo` + float16, Separate ប្រើ CUDA, Render ប្រើ NVENC — លឿនបំផុត។
- CPU only: ការកែលម្អទាំងអស់នៅតែជួយ (គ្មាន probe/decode ស្ទួន, ប៉ារ៉ាឡែល, batch writes) តែ Separate និង STT នៅតែយឺតជាង GPU ច្រើនដង — នោះជា hardware limit មិនមែន bug ទេ។


## Source: KHMERDUB_AUTO_REPAIR_IMPLEMENTATION_PLAN.md

# KhmerDub Assisted Error Repair — Implementation Plan

**Status:** Proposed; not started. This document is a sequence of approval-gated work phases, not evidence that anything has been implemented or tested. It follows the current local Next.js + FastAPI + SQLite architecture described in [the architecture assessment](KHMERDUB_AUTO_REPAIR_ARCHITECTURE.md).

## Verified baseline

- Frontend: Next.js 14.2.35 / React 18.3.1 / TypeScript 5.7.2; App Router; shared `frontend/lib/api.ts`; toast provider; no app-level `error.tsx` or `global-error.tsx` found.
- Backend: FastAPI and Uvicorn; direct SQLite access in `backend/db.py`; migration logic is in code; `backend/jobs.py` owns in-process asyncio stage tasks; export runs in threads and stores job state in memory.
- Existing tests: `backend/tests/test_units.py` (unittest). README identifies `python -m unittest discover -s tests -v`, `python -m compileall -q .`, `npm run typecheck`, and `npm run build`. None were run for this plan.
- Git: no `.git` directory; branch/worktree rollback is currently unavailable. Do not run `git init` as part of implementation without approval.
- Existing logs, model/provider content and credentials need to be treated as sensitive. Gemini/Claude keys are stored in SQLite settings.

## Proposed phases

### Phase 0 — Approve a safe development baseline

**Objective:** make future changes reversible without touching user media/settings unexpectedly.  
**Scope:** owner chooses backup location and approves Git initialization or another versioned copy; define local admin access model, data-transfer policy and retention policy. Create a private local repository or verified backup only after approval.  
**Non-goals:** code changes, migration, deployment, diagnostic upload.  
**Verification:** demonstrate restore from the approved backup; confirm no `data/`, secrets, model files, temp videos, or runtime logs are staged unless explicitly intended.  
**Acceptance:** a verified rollback point exists; baseline state and excluded paths are documented.  
**Approval gate:** separate approval required before Git/bootstrap/backup actions because the folder currently has no `.git`.

### Phase 1 — Error taxonomy and redaction policy

**Objective:** define one safe normalized error envelope and redaction rules before capture is wired in.  
**Scope:** taxonomy for frontend, HTTP, database, pipeline, providers, TTS, FFmpeg, timing/export; severity; stable module/stage names; correlation ID format; sanitizer rules and forbidden fields.  
**Verification:** unit cases for bearer/API keys, query values, URLs, Windows usernames/paths, transcript/caption snippets, FFmpeg stderr, provider bodies, and oversized stack traces. Include positive checks that useful exception class, stage and status survive.  
**Acceptance:** no secret or media/user content survives sanitizer fixtures; duplicate sources can be recognized without double-counting.  
**Approval gate:** approve captured field list and whether any diagnostic metadata may be sent to a cloud LLM.

### Phase 2 — Persistent diagnostic store and migrations

**Objective:** persist grouped events and audit decisions in SQLite safely.  
**Scope:** add the six proposed tables through a versioned, transaction-safe migration mechanism compatible with the existing `db.init_db()` process; set foreign-key enforcement; indexes; event idempotency; bounded writes; cleanup. Preserve existing project records and settings.  
**Non-goals:** executing repair tasks, altering pipeline behavior, deleting old logs.  
**Verification:** migration from a copy of current DB, repeat migration, rollback/recovery on a copied DB, FK behavior, dedup counts, concurrent writes, expiry cleanup, backup/restore.  
**Acceptance:** migration is repeatable and non-destructive; old tables/rows/settings survive; diagnostic store tolerates database failure without crashing core work.  
**Approval gate:** approve schema and migration on a backup before migration of the working DB.

### Phase 3 — Backend and worker instrumentation

**Objective:** make backend exceptions and long-running worker failures discoverable.  
**Scope:** request ID middleware/exception handler; expected 4xx classification; sanitized DB wrapper boundaries; per-stage capture in `jobs.run_pipeline`; provider, TTS, FFmpeg/export and subtitle/timing boundaries; associate job/project pseudonym; write structured logs with correlation IDs. Keep ordinary progress writes lightweight.  
**Verification:** unit/integration tests inject failures into each category, assert one event with the expected stage/module and no sensitive content, and verify a capture-store failure does not mask the original exception or mark failed work successful. Exercise timeout, cancellation, retries and restart/recovery paths.  
**Acceptance:** failure from each listed backend category creates a safe, traceable event; successful retry is represented as recovered/attempted, not a false open critical incident.  
**Approval gate:** code change review and data handling sign-off.

### Phase 4 — Frontend capture and API correlation

**Objective:** capture render/runtime and failed API diagnostics without exposing user input.  
**Scope:** App Router `error.tsx` and root `global-error.tsx`; unhandled rejection handler; central `api.ts` capture; request/correlation ID propagation; user-facing Khmer/English fallback with safe reference ID.  
**Verification:** component boundary tests, promise event tests, network/4xx/5xx tests, dedup tests, payload inspection proving no captions, form bodies, query secrets or source URLs.  
**Acceptance:** browser can display a stable reference code, API and backend events share that code where possible, and error reporting never recursively fails noisily.

### Phase 5 — Local diagnostics dashboard and admin control

**Objective:** provide a Khmer-first error inbox and auditable local administration.  
**Scope:** summary, filters, module/stage view, event detail, acknowledge/resolve/reopen/ignore, retention status, empty/loading/error states, secondary English labels, access control and CSRF/origin validation. Use current typography and design system.  
**Verification:** API authorization tests, unauthorized browser/loopback attempts, pagination/filter tests, localization, keyboard/accessibility, no content leakage, retention deletion dry-run.  
**Acceptance:** dashboard shows observed facts separately from suggestions and decisions; unauthenticated calls cannot read, mutate or export diagnostics.

### Phase 6 — AI diagnosis and draft repair tasks (no execution)

**Objective:** prepare structured hypotheses and task drafts while keeping model output inert.  
**Scope:** optional request; consent summary; second redaction at provider boundary; bounded payload; strict JSON schema; module allowlist; prompt-injection labeling; rate limits; retry state; audit record; diagnosis confidence and evidence. Draft Codex tasks only.  
**Verification:** mocked-provider tests for valid/invalid JSON, hostile log strings, secret injection, irrelevant user text, oversized output, model outage, Ollama/cloud provider selection, and duplicate generation.  
**Acceptance:** only schema-valid diagnosis stored; no generated code or command can be executed; cloud send requires explicit consent; failures remain visible and retryable.

### Phase 7 — Manual Codex handoff

**Objective:** deliver a clear task to a human without launching an agent.  
**Scope:** task approval, immutable task hash, Markdown/JSON export, status updates, run result/test evidence attachment, audit log. Require a Git branch/worktree once phase 0 establishes Git.  
**Verification:** reject stale/modified task hash, duplicate export/run idempotency, path traversal and unsafe serialized fields, audit actor/action, user workflow to open the approved project/worktree.  
**Acceptance:** exported task contains only approved sanitized data; no child process is created; source changes are reviewable in a branch and can be discarded.

### Phase 8 — Optional supervised SDK/CLI spike (separate approval)

**Objective:** evaluate a future Codex execution path independently from production UI.  
**Scope:** throwaway branch/worktree, local manual prototype using current official Codex CLI or SDK/app-server docs; restrict filesystem/network; require approval events; record process/thread status; never access production user media/settings.  
**Verification:** demonstrate cancellation, duplicate suppression, timeout/restart recovery, write-scope denial, approval event handling, redacted logs and no run when approval is absent.  
**Acceptance:** documented threat model and measured operational behavior; a human can review diff/tests before merge. If the experiment cannot enforce a bounded workspace, stop and retain manual handoff.  
**Approval gate:** explicit approval required to install tooling/dependencies or launch Codex programmatically.

### Phase 9 — Rollout, retention and recovery

**Objective:** safely release diagnostics and train operator workflow.  
**Scope:** local-only pilot, export/restore instructions, event retention, delete diagnostics control, no automatic deployments, failure-mode dashboard, operator guide. Optional Sentry only after a separate egress/privacy review.  
**Verification:** full backend unit/integration checks, frontend typecheck/build, critical path smoke/E2E, migration and restore test, redaction audit, security review, controlled injected failures.  
**Acceptance:** all named tests pass with evidence, restore works, no unauthenticated access or secret leakage, repair cannot proceed without required approval, deployment remains manual and separate.

## Proposed endpoint sequencing

1. Phase 2/3 internal write service only.
2. Phase 5 read/list/update endpoints under `/api/admin/diagnostics`.
3. Phase 6 diagnosis and task-draft endpoints, disabled until configured and consented.
4. Phase 7 export/attach-results endpoints, no process-spawn route.
5. Phase 8 execution APIs only if separately approved and only with explicit run approval.

## Testing strategy

- Follow current backend unittest convention for pure sanitizer, fingerprint, state transition, migration, and authorization tests. Use temporary SQLite databases and fake provider/subprocess adapters.
- Add focused FastAPI TestClient tests for error capture APIs, auth, body limits, CSRF/origin, rate limiting and fault isolation.
- Frontend tests should verify App Router boundary fallback, unhandled promise behavior, API redaction, accessible bilingual messages and correlation ID display. Add the lightest test runner only if existing tooling has none; dependency choice is deferred until implementation approval.
- Integration tests inject synthetic failures through representative stages: media separation/FFmpeg, STT, LLM translation/refine, TTS, timing, export, SQLite busy/constraint, and browser request failure. Do not use real video or API keys in fixtures.
- Before rollout use the README commands from the correct folders: backend `python -m compileall -q .`, `python -m unittest discover -s tests -v`; frontend `npm run typecheck`, `npm run build`. These commands are proposed verification, not run results.
- Security tests cover secrets, local paths, URL query strings, hostile log instructions, duplicate task execution, unauthorized local callers, stale approvals, file/path allowlists, command approvals and rollback on a disposable copy.

## Dependency estimate and effort

| Phase | Likely new runtime dependencies | Relative effort |
|---|---|---|
| 0–5 local capture/dashboard | None expected; existing FastAPI/SQLite/React APIs are adequate | Medium |
| 6 diagnosis | None if reusing current Gemini/Claude/Ollama adapter | Medium; includes consent, redaction and validation |
| 7 manual handoff | None | Low |
| 8 automated runner | Official Codex SDK/CLI tooling; exact dependency/runtime depends on chosen supported surface | High; install only after approval |
| Optional Sentry | `sentry-sdk`, `@sentry/nextjs`, hosted project or self-hosted stack | Medium to high; data governance and operations included |

No code phase should claim 100% prevention. Acceptance should be measurable per error class and security boundary, with known gaps explicitly listed.

## Approval and stop conditions

This plan does not authorize implementation. Before code work, approve Phase 0 approach and the diagnostic fields/data-transfer policy. Before database writes, approve the schema/migration. Before any CLI/SDK process integration, approve installation, sandbox boundaries, and the exact human-approval interaction. No phase includes production deployment or automatic merge.



