# Troubleshooting and security notes

## Source: README-STT-FIX.md

# STT Fix — `module 'providers.stt' has no attribute 'transcribe_window'`

## មូលហេតុ (Root cause)

កំហុសនេះមកពីការដំឡើងមិនពេញលេញ (partial install) មិនមែនមកពីវីដេអូទេ៖

- `khmerdub-processing-fast` មានឯកសារ 2 ដែលត្រូវគ្នា៖
  `backend/pipeline/stt.py` (ហៅ `transcribe_window`)
  និង `backend/providers/stt.py` (មាន `transcribe_window`)។
- តែ `khmerdub-updated` មាន `backend/providers/stt.py` ចាស់ ដែល**គ្មាន**
  `transcribe_window` ទេ (វាត្រូវបានលុបក្នុងពេលធ្វើ P0 rebuild)។
- នៅលើកុំព្យូទ័ររបស់ John ឯកសារ `pipeline/stt.py` ថ្មីត្រូវបានចម្លងរួច
  តែ `providers/stt.py` ចាស់នៅដដែល — ដូច្នេះ STT ចាប់ផ្តើមហើយបរាជ័យភ្លាម
  ជាមួយ `module 'providers.stt' has no attribute 'transcribe_window'`។

ដំណឹងល្អ៖ Ingest រួចរាល់ត្រឹម 0:48 វិនាទី — Ingest លែងជាប់ទៀតហើយ។
Separate audio 16:55 នៅ 0.1/s គឺ Demucs លើ CPU (GPU មិនទាន់ active)។

## អ្វីដែលបានជួសជុលក្នុងកញ្ចប់នេះ

1. `backend/providers/stt.py` — ឯកសារពេញលេញដែលមាន `transcribe_window`
   (ចម្លងឯកសារនេះឱ្យបាន)។
2. `backend/pipeline/stt.py` — ឥឡូវមាន fallback៖ បើ `providers/stt.py`
   ចាស់គ្មាន `transcribe_window` វានឹងប្រើវិធីចាស់ (`_slice` + `transcribe`)
   ជំនួសវិញ មិនបរាជ័យទាំង stage ទេ — យឺតជាងបន្តិចតែដំណើរការ។

## របៀបដំឡើង (សំខាន់៖ បិទ backend ជាមុនសិន)

1. **បិទ backend ជាមុនសិន** — បិទបង្អួច backend terminal។
   (ចម្លងឯកសារពេល backend កំពុងរត់អាចធ្វើឱ្យ Windows មិនចម្លងឯកសារខ្លះ។)
2. Extract zip នេះ រួចចម្លងថត `backend/` ទៅលើ `D:\Cam_Studio\backend\`
   (Overwrite / Replace ទាំង 2 ឯកសារ)។
3. ពិនិត្យថាឯកសារត្រឹមត្រូវ — ក្នុង `D:\Cam_Studio` វាយ៖
   `.\.venv\Scripts\python.exe -c "import sys; sys.path.insert(0, 'backend'); from providers.stt import transcribe_window; print('STT OK')"`
   ត្រូវឃើញ `STT OK`។ បើឃើញ error សូមធ្វើជំហានទី 2 ម្តងទៀត។
4. បើក backend ឡើងវិញ។
5. ក្នុង KhmerDub បើក project នេះ ចុច **Resume / Retry** — STT នឹងចាប់ផ្តើមឡើងវិញ
   (chunk ដែលរួចរាល់នឹងមិនធ្វើម្តងទៀតទេ)។

## CHANGES

- `backend/pipeline/stt.py`: បន្ថែម `import subprocess`, `_slice()` fallback,
  និង `hasattr(stt_provider, "transcribe_window")` branch។
- `backend/providers/stt.py`: ឯកសារពេញលេញពី processing-fast ដែលមាន
  `transcribe_window`, `transcribe`, `_transcribe_samples`។


## Source: KHMERDUB_AUTO_REPAIR_SECURITY_REVIEW.md

# KhmerDub Assisted Error Repair — Security Review

**Review type:** design-time review based on read-only inspection. No code, database, settings, dependencies or runtime processes were changed.  
**Status:** proposed controls; no new diagnostics system exists yet.

## 1. Scope and confidence

This review covers a local Windows desktop application with a Next.js frontend, FastAPI backend, SQLite data, background media processing, AI-provider credentials, local runtime logs and a proposed path to Codex-assisted repair. It is not a penetration test, dependency audit, Windows sandbox validation or legal/privacy assessment.

### Verified observations

- `start.ps1` launches Uvicorn on `127.0.0.1:8000` and Next.js on its local port, and redirects standard output/error to files under `run-logs/`.
- FastAPI CORS allowlists localhost frontend origins, with credentials disabled. No authentication dependency or admin-session control was found in the inspected API bootstrap. CORS is not authentication and does not block local processes or all browser-origin attacks.
- Gemini/Claude API keys are stored in the SQLite `settings` table as JSON values. The settings read API returns empty strings plus `*_set` booleans; encryption at rest was not found in the inspected settings path.
- The error text fields in project/job state may contain exception strings. Export-job status/error is process memory. Raw log files exist. Their content was not opened as part of this task.
- Pipeline and export work execute inside the local backend process using asyncio tasks, threads and subprocesses. No repair runner exists.
- There is no `.git` directory, so Git-based isolation/review/rollback is not currently available in this workspace.

## 2. Security objectives

1. Diagnostics must not expose API credentials, personal filesystem paths, source URLs, user video/audio, transcript text, translated captions, glossary content or raw provider requests.
2. Local status must not imply that loopback is a complete trust boundary. Restrict privileged diagnostics with authentication and request-origin protections.
3. AI may analyze but cannot execute code, commands, SQL, filesystem changes or deployment actions.
4. Every approval must be explicit, scoped to a version/hash and recorded. Stale approvals cannot authorize changed tasks or diffs.
5. Repair work must be isolated, reviewable, tested and reversible. No automatic merge/deployment.
6. Fail closed when authorization, task validation, sandboxing, approval handling or result verification is unavailable.

## 3. Threats and required controls

| Threat | Risk | Required control |
|---|---|---|
| API key or token appears in exception/log/model prompt | Account compromise or unexpected spend | Central redaction for authorization headers, query parameters, known key formats and configured secret values; never log request/response bodies; regression fixtures; scrub again before AI egress and handoff export. |
| User content leaks through captions, filenames, source URL, FFmpeg stderr or stack data | Privacy/copyright exposure and external disclosure | Explicit allowlist for diagnostic fields; default to counts/IDs/hashes; no media capture; strip local paths and URL query data; cap stack/stderr length; keep request body capture disabled. |
| Malicious text in an error/log steers AI diagnosis (prompt injection) | Model generates unsafe repair plan or asks for secret disclosure | Treat all error-derived strings as untrusted quoted evidence; no tools during diagnosis; strict output schema and module allowlists; human reviews diagnosis; never trust model instructions. |
| Cross-origin web page invokes loopback admin endpoint | Unauthorized access to diagnostics or task actions | Bind to loopback; require unpredictable local admin session/token; same-origin checks and CSRF token for mutation; restrictive CORS; validate `Host`/`Origin`/`Sec-Fetch-Site` where appropriate; no wildcard origins; no ambient credential assumption. Test browser privacy protections on supported browsers. |
| Local process or malware uses the bridge | Local privileged task execution | Treat local callers as untrusted; short-lived, high-entropy bridge token stored outside frontend code; constant-time comparison; no token in URL/logs; endpoint binds only loopback; per-action approval and rate limits. Consider OS-user ACLs for token file. |
| Duplicate event/task/run from retry or race | Repeated execution or misleading counts | Unique occurrence idempotency key; unique active task key; atomic status compare-and-set/transaction; per-task lock; execution nonce and expiry; exactly one active run per task. |
| Path traversal or arbitrary working directory passed to Codex | Source and user files become agent-accessible | Validate all task paths against canonical approved repo root; no client-supplied cwd; resolve symlinks/junctions and reject escape; do not write to temp/media/settings folders; use separate worktree once Git exists. |
| Codex/AI runs destructive shell or network command | Data loss, credential exfiltration, supply-chain change | Manual handoff first. If automated later: default restricted sandbox, no unrestricted approval mode, no network unless separately approved, read-only context until explicit file-change approval, command allowlist plus per-run review, kill switch/time/resource limits. Never execute model-provided commands directly. |
| Source change overwrites user work | Loss of uncommitted code/data | Before Codex phase, establish Git or verified backup; refuse automated edit if worktree is dirty unless user explicitly chooses a safe isolated worktree; task-specific branch/worktree; diff hash; no auto-commit/merge; restore instructions and tested rollback. |
| Stale or forged approval authorizes a different change | Unreviewed modifications | Approval records contain task version/hash, exact action/scope, approver and expiration; invalidate on task, branch or diff change; separate approval for tests, merge and deployment. |
| SQLite migration or diagnostic failure damages core app | Corrupt DB or processing disruption | Versioned transaction-safe migration; backup first; migration tested on copy; bounded, short diagnostic writes; failures to store diagnostics must not replace original app error; retention cleanup dry-run and explicit confirmation. |
| Raw logs retained indefinitely | Long-lived secrets/content leak | Audit log and ordinary diagnostic retention separately; default 30-day event retention and 90-day task/audit proposal; cleanup and “delete diagnostics” control; log rotation/size caps; do not copy raw runtime logs into AI tasks. |
| False “100% fixed” status | Users export broken media or trust unverified code | Distinguish detected, acknowledged, diagnosed, code changed, test passed, reviewed, merged. Require verifiable evidence at every status; tests passing do not prove translation correctness or zero defects. |

## 4. Trust boundaries

### Browser to local web/API

The browser is untrusted even when the UI runs on the same machine. Do not expose diagnostics mutation endpoints without administrator authorization, CSRF/origin protections, request-size limits and strict schemas. CORS is defense-in-depth, not caller authentication.

### Application to AI provider

This boundary crosses the machine if Gemini/Claude is selected. Before sending data, show the user a concise field-level summary and obtain explicit consent for diagnostics data transfer. The proposal should send no user content. Use a local-only Ollama route only after validating loopback/allowlisted endpoint and preventing arbitrary URL changes to SSRF-like internal access.

### Application to Codex runtime

Manual task export is the only v1 boundary. A local Codex process can read/write whatever its filesystem permissions and sandbox permit; the app should not pass production data or credentials into its environment. If SDK/app-server is later used, run from a dedicated worktree and implement the official approval protocol, filesystem/network scope, streaming lifecycle, cancellation and result persistence. Do not infer approval semantics from an AI response.

### Database and local files

Treat SQLite, project files, model cache, `.env`-like configuration and runtime logs as sensitive local data. Protect with Windows account ACLs, backup/retention decisions and exclusion from Git. The existing key-masking API is useful but does not encrypt stored values.

## 5. Safe event schema policy

### Allowed by default

- Random event/group ID; UTC time; application version; error category/severity; exception type; safe stage/module; route template; HTTP status; elapsed time; item counts; provider/model alias; retry count; normalized stack frames limited to application paths; random request/correlation ID; HMAC/hash project reference if necessary.

### Denied by default

- API keys, OAuth/bearer tokens, cookies, environment dumps, request headers, request/response bodies, SQL parameters, provider prompts/responses, video/audio bytes, screenshots/session replay, source URLs, user-chosen title, speech text, Khmer captions, glossary terms, local Windows username/path, raw FFmpeg commands and full subprocess stderr.

Only add fields to the allowlist after documenting necessity and retention. Avoid stable hashes of low-entropy user content; if correlation is necessary, use a keyed hash with secret kept out of logs/AI requests.

## 6. Codex workflow safeguards

### V1: manual handoff

- Generate inert Markdown/JSON only after task approval.
- Include the sanitized evidence, uncertainty, target modules, expected checks and stop conditions.
- Explicitly instruct the recipient to inspect first, avoid unrelated edits, show the diff and stop before commit/merge/deploy.
- Never attach credentials, user video, captions, raw logs, `.env`, database files or unreviewed shell commands.
- Human opens Codex against the approved repo and worktree. No direct Desktop API/private IPC is assumed.

### Future supervised CLI/SDK

- Run under the Windows user account in a dedicated branch/worktree with a canonical root allowlist.
- Use official documented Codex CLI/SDK/App Server surfaces only; pin and review versions. Keep Codex authentication outside the app database and never forward user tokens into generated-code environments.
- Require human approval for any source-file write or permission escalation. Keep network disabled unless separately approved. Do not use full-auto/unrestricted modes for repair execution.
- Display command, working directory, requested permissions and diff. Reject absolute paths outside the worktree, symlink escapes, unexpected binaries, package scripts that require broad access, and tasks that change tests/dependencies beyond approved scope.
- Run tests in the worktree with time/resource limits and sanitized environment; tests themselves execute project code and are not risk-free.
- Separate approval for merge and deployment. No automatic production deployment is permitted.
- Provide cancellation and cleanup; preserve worktree/diff after failures for review; rollback by discarding isolated worktree or restoring verified backup.

OpenAI currently documents local CLI use, a Codex SDK for programmatic local threads, and App Server as a client protocol with explicit command/file change approval requests. This supports evaluating those official integration surfaces; it does not establish an API for controlling the Codex Desktop UI. [Codex CLI](https://developers.openai.com/codex/cli/), [Codex SDK](https://developers.openai.com/codex/sdk/), [App Server approvals and protocol](https://developers.openai.com/codex/app-server/), [Codex platform overview](https://developers.openai.com/blog/codex-as-a-platform).

## 7. Sentry privacy decision

Sentry has official integrations for both Next.js and FastAPI, but a hosted instance is an external recipient of telemetry. If selected, use error events only initially, disable Session Replay, avoid user identity and request bodies, configure redaction before sending, document region/retention/access, and validate events with synthetic secrets and caption-like data. A self-hosted deployment avoids an external SaaS recipient but adds patching, storage, access control and backup obligations. This review recommends local-only diagnostics first, then a separate privacy decision if remote monitoring is needed. Sources: [Sentry Next.js](https://docs.sentry.io/platforms/javascript/guides/nextjs/), [Sentry FastAPI](https://docs.sentry.io/platforms/python/integrations/fastapi/).

## 8. Approval and audit controls

Record these actions in immutable audit history: event/group status changes, diagnosis request/data consent, task create/edit/export, handoff approval/rejection, run start/stop/result, test result attachment, diff hash change, review, merge approval, retention deletion and settings change affecting telemetry. Audit entries must contain actor/action/entity/time, decision, task/diff hash and safe reason. Do not store raw prompts, credentials or sensitive content in the audit log.

Require distinct gates:

1. Approval to send redacted diagnostics to a cloud model.
2. Approval to export a task to Codex.
3. Approval before source file modifications in any future automated mode.
4. Human code review and tests before merge.
5. Separate explicit approval for merge; deployment is always manual and separate.

## 9. Risks requiring owner decisions

- What diagnostics are allowed to leave the machine, and which configured providers are approved for that purpose?
- Is the product strictly single-user/local, or should other Windows/LAN users access it?
- Should credentials currently stored in SQLite be protected by Windows DPAPI or another OS-backed secret store in a future, separately scoped security change?
- Which Windows directories and data files are explicitly off-limits to Codex, including the active `data/` and temp media roots?
- What event/task/audit retention period does the owner want? The 30/90-day values above are proposals only.
- Should Sentry be considered despite telemetry egress, or remain excluded?

## 10. Review conclusion

The safest useful first release is a local, authenticated, redacted error inbox with optional schema-validated AI diagnosis and manual Codex task export. Keep automatic code execution out of scope until Git rollback, worktree isolation, an authenticated local bridge, execution sandboxing and approval handling have been independently implemented and tested. Do not describe the system as capable of preventing all future defects or guaranteeing that every dubbing step is correct.



