# CamDub Studio v3.0 — 2026-12-12

Full audit and bug-fix release. Root causes found in the real codebase and fixed:

- **Retention cleanup deleted unexported movies** (startup + hourly, 24h by folder mtime; manual cleanup deleted every non-busy workspace). Now only exported projects expire, unexported/orphan workspaces are never auto-deleted, manual cleanup requires confirmation, and deletions are logged.
- **Start "error port 8000"**: uncached heavy health probes on every start, synchronous work on the event loop, uploads spooling to a full C: drive, and a 60s frontend timeout. Fixed with probe caching, worker threads, upload spooling to the temp drive, longer timeouts, and structured Khmer errors (no bare 500).
- **Missing CSS** (`tokens.css` / `editor-tokens.css` imported but absent) shipped; the app no longer depends on a stale `.next` build.
- **Editor crash** from hooks called after early returns fixed by the reference-layout editor port.
- **AI check saved nothing on failure**: repair now applies and persists per batch, retries once then skips, with a circuit breaker and fixed / remaining / needs-human results plus retry-failed-only.
- **Coverage lied at 100%**: coverage and the export gate now check voice files on disk and listen to them (duration and loudness) and name the missing line.
- **Recovery**: relink-source (duration-checked), regenerate-background, and recover-voice (adopt surviving clips, generate only the missing ones, resumable).
- **Version** is v3.0 / 3.0.0 in the UI, Settings, package metadata, and `/api/health`.

Verified: backend 22 new tests pass (full suite 173 passed, 11 pre-existing failures, 3 skipped); frontend typecheck 0 errors and production build OK.

---

# TTS Timeout Fix — Edge TTS បរាជ័យ 1668 ប្រយោគ (timeout)

# TTS Timeout Fix — Edge TTS failed 1668 sentences (timeout)

## មូលហេតុពិត / The real cause

John's screenshot showed the auto-fix panel finally revealing the truth:
**Edge TTS failed 1668 sentences — 1664 of them by timeout.**

The investigation found the timeout was much shorter than anyone thought:

| Timeout | Before | After |
|---|---|---|
| Per Edge call (`providers/tts_edge.py`) | **20s** | **60s** |
| Per segment (`pipeline/tts.py`) | 120s | **300s** |

- **The 20s per-call timeout was the killer.** On a slow connection one Edge call needs more than 20s, so every attempt died at 20s. Each segment then burned its whole 120s budget on 4–5 futile 20s attempts and failed — 1664 times in a row.
- **Queue time counted against the deadline.** The old code wrapped the whole synthesis (including waiting for a free Edge slot) in the 120s timer. With 8 slots and 1668 segments, later segments timed out while still *waiting in line*, without ever calling Edge at all.
- **A timeout killed the segment immediately.** No retry — one timeout and the line was marked failed.

## អ្វីដែលបានផ្លាស់ប្តូរ / What changed

### `backend/config.py` — new settings (all overridable with env vars)
- `TTS_SEGMENT_TIMEOUT_SECONDS` — default **300** (was hardcoded 120)
- `TTS_EDGE_CALL_TIMEOUT_SECONDS` — default **60** (was hardcoded 20)
- `TTS_TIMEOUTS_BEFORE_SLOWDOWN` — default **5** (timeouts before concurrency halves)
- `TTS_CONCURRENCY` is unchanged and still honoured (default 8).

### `backend/providers/tts_edge.py`
- Default timeout of `synthesize()` / `synthesize_strict()` raised **20s → 60s**.

### `backend/pipeline/tts.py` — the main fix
1. **Longer timeouts:** per-call 60s, per-segment 300s (from config).
2. **Retry timeouts once:** a segment that times out is retried once after a 5s pause before it is recorded as failed. A retried segment that then succeeds counts as **done**, not failed.
3. **Adaptive concurrency (new `_AdaptiveGate`):** workers take a slot *before* the per-segment timer starts, so queue time never counts against a segment's deadline. When timeouts pile up, the effective Edge concurrency halves every 5 timeouts (8 → 4 → 2 → 1) instead of hammering a slow connection at full load. The run summary now reports `final_concurrency` so the panel can show it.
4. The typed Khmer timeout error and per-kind counts in the auto-fix panel are unchanged — a retried-then-succeeded line is counted as done, a twice-timed-out line is counted failed with kind `timeout`.

### `backend/main.py` — one hardening
- `GET /api/projects/{id}` (which the export page polls every 5s during a long export/TTS run) had **no error handling at all**. If a read failed while the export thread was writing heavily to SQLite, it returned a bare 500. It now returns **503 with a Khmer message** (same pattern as the coverage endpoint) and logs the traceback.
- **Honest note about the "(500)" toast:** its exact source could *not* be pinned from the code available — every catch site on the export page already shows the server's Khmer reason, and `lib/api.ts` was never provided, so the client-side formatting cannot be checked. The one unguarded endpoint on the export page's path is now guarded; if the toast came from there, it will now show the Khmer reason instead of "(500)". If a "(500)" toast still appears after installing, send a screenshot of the backend terminal lines starting with "Traceback" right after it happens.

## អ្វីដែលមិនបានផ្លាស់ប្តូរ / What did NOT change
- No frontend files changed — **no `npm run build` needed** for this zip.
- No change to the 500-fix error mapping, the export gate, or the auto-fix flow.
- Never fakes audio, never uses demo tones in a real export, never silently skips dialogue, never deletes segments.

## ⚠️ សូមធ្វើតេស្ត 1 នាទីនេះ មុនពេលដំឡើង / 1-minute test BEFORE installing

Run this in `D:\Cam_Studio` (PowerShell):

```
.\.venv\Scripts\python.exe -m edge_tts --voice km-KH-SreymomNeural --text "សួស្តី! ខ្ញុំជាចុងភៅ។" --write-media D:\test-khmer.mp3
```

- **If it creates `D:\test-khmer.mp3` and you can play it:** Edge TTS works from your PC — install this zip, it will fix the timeouts.
- **If this command itself times out or fails:** the problem is your **network / firewall / VPN**, not the code — no timeout increase can fix a connection that cannot reach Edge at all. Check your internet, firewall, and VPN, and try a different network. Then run the test again.

## របៀបដំឡើង / Install (backend only)

Install order (all previous zips first):
`khmerdub-export-500-fix.zip` → `khmerdub-export-autofix.zip` → `khmerdub-responsive-autofix-voice.zip` → `khmerdub-auto-repair-loop.zip` → **this zip**.

1. Stop the backend (close `start.ps1` / stop the backend terminal).
2. Copy the `backend/` files from this zip over `D:\Cam_Studio\backend\` (same paths).
3. In `D:\Cam_Studio`, run: `.\.venv\Scripts\python.exe -m compileall backend` — it must pass with no errors.
4. Run `start.ps1` again.
5. **No frontend rebuild needed** — no frontend files changed.
6. Go to the Processing page and press **Resume** on Voice synthesis (or click Export — auto-fix will generate the voice). The first run will be slower than before on purpose: fewer parallel calls, longer waits, one retry per timed-out line — but lines that used to fail at 20s should now succeed.

Optional tuning (only if timeouts continue): in `start.ps1` or the environment, set `TTS_EDGE_CALL_TIMEOUT_SECONDS=90` or lower `TTS_CONCURRENCY=4` before starting the backend.

## បានផ្ទៀងផ្ទាត់ / Verified in VM
- `python3 -m compileall` passes on all 4 backend files (re-run on files extracted from the shipped zip, byte-identical).
- **23/23 new unit tests pass** (`/tmp/test_tts_timeout.py`, not shipped, mocked Edge calls — the VM network blocks real Edge TTS): timeout-once-then-succeed counts as done; timeout-twice counts as failed with kind `timeout`; adaptive concurrency halves 4 → 2 → 1; mixed-run summary counts correct; queue time does not count against the deadline.
- Previous suites still pass: auto-repair-loop **27/27**, responsive-autofix **36/36** — no regression.
- **Not verifiable in the VM:** a live Edge TTS call (VM network blocks the Edge WebSocket) and `tsc`/`npm run build` (no frontend files changed, so no build is needed). John must confirm with one real Voice synthesis run on his PC.

# Changelog

## Source: CHANGES.md

# KhmerDub — Auto-Repair Loop (វដ្តជួសជុលដោយស្វ័យប្រវត្តិ)

## បញ្ហា (The problem)

After processing finishes, the export page always shows a few sentences left to fix
(ឧទាហរណ៍៖ គុណភាព 99.8%, 1915/1919 ប្រយោគឆ្លង, នៅសល់ 4 ប្រយោគ)។ អ្នកត្រូវកែដោយដៃ
ម្តងហើយម្តងទៀត ហើយប៊ូតុង "AI ពិនិត្យ និងកែបញ្ហា" មិនបានជម្រះវាឱ្យអស់ល្អ —
បញ្ហាត្រលប់មកវិញរាល់ពេល។

## មូលហេតុ (Root causes found)

1. **ការ​ផ្ទៀងផ្ទាត់ (Verify) គ្រាន់តែ​រាយការណ៍ មិន​បាន​ជួសជុល។** ដំណាក់កាល
   Verify meaning បាន​បន្ថែម​សញ្ញា (flag) លើ​ប្រយោគ​ដែល​មាន​បញ្ហា ហើយ​ឈប់​ត្រឹម​នោះ។
   មិន​មាន​ជំហាន​ណា​មួយ​ដែល​ហៅ AI ឱ្យ​កែ​ប្រយោគ​ទាំង​នោះ​ឡើយ។
2. **ច្បាប់​លេខ (numbers rule) បង្កើត​សញ្ញា​ខុស (false positives)។**
   - លេខ​មាន​សញ្ញា​ក្បៀស (comma) ដូចជា "1,000" ត្រូវ​បាន​អាន​ជា "1" — ដូច្នេះ
     "1,000" មិន​ត្រូវ​នឹង "1000" ទេ ទោះ​បី​ជា​វា​ជា​លេខ​តែ​មួយ​ក៏​ដោយ។
   - ពាក្យ​ខ្មែរ "កន្លះ" (0.5) មិន​ត្រូវ​បាន​ស្គាល់​ទេ — "មួយកន្លះ" មិន​ត្រូវ​នឹង
     "1.5" ទេ។ AI កែ​ប្រយោគ​បាន​ត្រឹម​ត្រូវ​ហើយ ប៉ុន្តែ​ច្បាប់​នៅ​តែ​បន្ថែម​សញ្ញា​ដដែល។
3. **"fix" ដែល​ជោគជ័យ​មិន​បាន​លុប​សញ្ញា​ចាស់​ចេញ។** ពេល AI កែ​ប្រយោគ​ដែល​មាន​សញ្ញា
   "meaning" (ពី​ការ​ពិនិត្យ​ដោយ LLM) សញ្ញា​ចាស់​នៅ​តែ​ជាប់ — ដូច្នេះ​ប្រយោគ​នោះ
   នៅ​តែ​បង្ហាញ​ថា "នៅ​សល់" ទោះ​បី​ជា​អត្ថបទ​បាន​កែ​រួច​ហើយ​ក៏​ដោយ។
4. **ទំព័រ Export មិន​បាន​ផ្ទុក​ទិន្នន័យ​ថ្មី​ឡើង​វិញ​ទេ។** ក្រោយ​ចុច
   "AI ពិនិត្យ និងកែបញ្ហា" ទំព័រ​នៅ​តែ​បង្ហាញ​លេខ​ចាស់ (99.8% / 4 ប្រយោគ)
   ហើយ​មិន​បាន​បង្ហាញ​ថា​ប្រយោគ​ណា​បាន​កែ ឬ​ប្រយោគ​ណា​នៅ​សល់​ដោយ​មូលហេតុ​អ្វី​ទេ។

## អ្វី​ដែល​បាន​ផ្លាស់ប្តូរ (What changed)

### `backend/db.py`
- តារាង​ថ្មី `repair_review` (project_id, segment_id, attempts, last_verdict,
  last_reason, needs_human, updated_at) — ចងចាំ​ថា AI បាន​ព្យាយាម​កែ​ប្រយោគ​ណា
  ប៉ុន្មាន​ដង ហើយ​ហេតុ​អ្វី​បាន​ជា​វា​មិន​អាច​កែ​បាន។
- មុខងារ​ថ្មី `get_repair_review`, `record_repair_review`, `clear_repair_review`.

### `backend/pipeline/verify.py`
- **ច្បាប់​លេខ​បាន​កែ៖** `NUMBER_RE` ឥឡូវ​អាន​លេខ​មាន​ក្បៀស ("1,000" = 1000) ហើយ
  `CHINESE_AMOUNT_RE` អាន​ចំនួន​ចិន​មាន​ក្បៀស ("1,000万" = 10 លាន)។ ពាក្យ
  "កន្លះ" = 0.5 ត្រូវ​បាន​បន្ថែម — "មួយកន្លះ" = 1.5។ លេខ​ដែល​ខុស​ពិត​ប្រាកដ
  (ឧ. 500万 ធៀប​នឹង 500,000) នៅ​តែ​ត្រូវ​បាន​បន្ថែម​សញ្ញា។
- **`review_flagged_segments()` ថ្មី៖** មុខងារ​រួម​សម្រាប់​ការ​ពិនិត្យ​ប្រយោគ​ដែល​មាន
  សញ្ញា — AI ពិនិត្យ​ជា​ក្រុម​ 8 ប្រយោគ, សម្រេច "pass" / "fix" / "review"
  សម្រាប់​ប្រយោគ​នីមួយៗ។ "pass" ត្រូវ​បាន​រក្សា​ទុក​ជា​ការ​លើកលែង (exemption)
  ដូច្នេះ​ការ​ផ្ទៀងផ្ទាត់​លើក​ក្រោយ​មិន​បន្ថែម​សញ្ញា​ដដែល​ឡើង​វិញ​ទេ។
  "fix" ដែល​ត្រលប់​អត្ថបទ​ដដែល ឬ​មិន​ត្រឹម​ត្រូវ ត្រូវ​បាន​រាប់​ជា​ការ​ព្យាយាម​បរាជ័យ។
  ប្រយោគ​ដែល AI មិន​អាច​កែ​បាន 2 ដង ត្រូវ​បាន​សម្គាល់ `needs_human` — AI មិន​សួរ​វា​
  ម្តង​ទៀត​ទេ រហូត​ដល់​អ្នក​កែ​អត្ថបទ​របស់​វា។
- **`auto_repair_loop()` ថ្មី៖** វដ្ត​ជួសជុល​ដោយ​ស្វ័យប្រវត្តិ​ក្នុង pipeline —
  ក្រោយ​ដំណាក់កាល Verify meaning, ប្រសិន​បើ​នៅ​មាន​ប្រយោគ​ដែល​មាន​សញ្ញា
  វា​ហៅ `review_flagged_segments` ហើយ​ផ្ទៀងផ្ទាត់​ឡើង​វិញ លើស​ពី **3 ដង**។
  ប្រយោគ​ដែល​នៅ​សល់​ក្រោយ 3 ដង ទៅ​កាន់ Review queue ហើយ​ការងារ​នៅ​តែ​បញ្ចប់
  **11/11 ដំណាក់កាល** — review មិន​ដែល​បញ្ឈប់ processing ឬ​រារាំង export ទេ។
  វដ្ត​នេះ​បញ្ចប់​ជា​និច្ច (bounded attempts, មិន​មាន infinite loop)។
- **`run()` បាន​កែ៖** ដំណាក់កាល Verify ឥឡូវ​គោរព​ការ​លើកលែង (exemptions) ដែល​បាន​
  រក្សា​ទុក​ពី​មុន (ពី​មុន​ការ​រត់ pipeline ឡើង​វិញ​បន្ថែម​សញ្ញា​លើ​ប្រយោគ​ដែល AI
  បាន​បញ្ជាក់​រួច)។ ប្រយោគ​ដែល​ខ្វះ​អត្ថបទ​ខ្មែរ​ត្រូវ​បាន​បន្ថែម​សញ្ញា
  `missing_translation` ហើយ pipeline **បន្ត​ទៅ​មុខ** (ពី​មុន​វា​ឈប់​ដោយ​កំហុស)។
  ការ​ជួសជុល​ដោយ​ស្វ័យប្រវត្តិ​ដំណើរការ​ក្រោយ​ការ​ពិនិត្យ​ដោយ LLM (របាយការណ៍ 85→98%)។

### `backend/main.py`
- `_repair_flagged_segments` ឥឡូវ​ជា wrapper ស្តើង​លើ
  `verify.review_flagged_segments` — ប៊ូតុង "AI ពិនិត្យ និងកែបញ្ហា" និង
  auto-repair loop ប្រើ​តក្កវិជ្ជា​តែ​មួយ។ លទ្ធផល​ត្រលប់​មក​វិញ​រួម​មាន `details`
  (fixed / passed / needs_human / skipped) សម្រាប់​ទំព័រ Export។
- `/verify` endpoint ឥឡូវ​ហៅ `verify.run(..., auto_repair=False)` — ការ​ពិនិត្យ​
  ដោយ​ដៃ​មិន​ចាប់​ផ្តើម​វដ្ត​ជួសជុល​ទេ។
- ពេល​អ្នក​កែ​អត្ថបទ​ខ្មែរ​របស់​ប្រយោគ​មួយ (`patch_segment`, `refine_segment`,
  `refine_all`) ប្រវត្តិ​ជួសជុល​របស់​វា​ត្រូវ​បាន​លុប — AI នឹង​ពិនិត្យ​វា​ឡើង​វិញ​
  លើក​ក្រោយ។
- `_remaining_flags_note` ឥឡូវ​បន្ថែម​ហេតុផល​ដែល​បាន​រក្សា​ទុក​សម្រាប់​ប្រយោគ​
  needs-human នីមួយៗ (ឧ. "— រឿងកំប្លែងមិនច្បាស់")។

### `frontend/app/projects/[id]/export/page.tsx`
- ក្រោយ​ចុច "AI ពិនិត្យ និងកែបញ្ហា" ទំព័រ​**ផ្ទុក​ទិន្នន័យ​ថ្មី​ឡើង​វិញ​ពី server**
  (coverage + project) ហើយ​បង្ហាញ​លទ្ធផល​ក្នុង​មួយ​ប្រយោគ៖
  ប្រយោគ​ណា​បាន​កែ (ពណ៌​បៃតង), ប្រយោគ​ណា​បាន​បញ្ជាក់, ប្រយោគ​ណា​នៅ​ត្រូវ​អ្នក​
  ពិនិត្យ​ដោយ​ដៃ **ជាមួយ​នឹង​ហេតុផល​ពិត​ប្រាកដ** និង​តំណ​ទៅ Editor។
- បញ្ជី "ប្រយោគដែលនៅសល់" ថ្មី បង្ហាញ​ប្រយោគ​នីមួយៗ​ជាមួយ​នឹង​ប្រភេទ​សញ្ញា
  (លេខ / អត្ថន័យ / អក្សរ​បរទេស / វាក្យសព្ទ) និង​ហេតុផល​របស់​វា (បង្ហាញ​ដល់ 6
  ប្រយោគ + "និង N ទៀត")។
- តំណ "ពិនិត្យ N ប្រយោគដោយដៃ" ទៅ​កាន់ `/editor?issues=1` ដែល​ត្រង​តែ​ប្រយោគ​
  ដែល​មាន​សញ្ញា​ប៉ុណ្ណោះ (ដូច​មុន)។

## អ្វី​ដែល​មិន​បាន​ផ្លាស់ប្តូរ
- មិន​មាន​មុខងារ / ប៊ូតុង / ផ្ទាំង​ណា​មួយ​ត្រូវ​បាន​លុប​ទេ។
- មិន​មាន​អត្ថបទ​ខ្មែរ​ដែល​មាន​ស្រាប់​ត្រូវ​បាន​ផ្លាស់ប្តូរ​ទេ (មាន​តែ​ស្លាក​ថ្មី
  សម្រាប់​អាកប្បកិរិយា​ថ្មី​ប៉ុណ្ណោះ)។
- មិន​ដែល​បង្កើត​អត្ថបទ​ខ្មែរ, លុប​ប្រយោគ, រំលង​ការ​សន្ទនា, កែ​ប្រយោគ​ដែល​បាន​
  ចាក់សោ, ឬ​បង្កើត​វឌ្ឍនភាព​ក្លែងក្លាយ​ទេ។
- ខ្សែ​អក្សរ "CamDub Studio" ពី zip ប្តូរ​ឈ្មោះ​ត្រូវ​បាន​រក្សា​ទុក។

## តម្រូវការ​ដំឡើង (Install order)
**ដំឡើង zip ទាំង​នេះ​ជា​មុន​សិន** (តាម​លំដាប់)៖
`khmerdub-export-500-fix.zip` → `khmerdub-export-autofix.zip` →
`khmerdub-responsive-autofix-voice.zip` → **zip នេះ**។

## វិធី​ដំឡើង (Install steps)
1. បញ្ឈប់ backend និង frontend (បិទ `start.ps1` / terminal ទាំង​អស់)។
2. ពន្លា zip នេះ ហើយ​ចម្លង​ឯកសារ​ទាំង 4 ទៅ​ក្នុង `D:\Cam_Studio\` (ជំនួស​ឯកសារ​ចាស់)៖
   - `backend\db.py`
   - `backend\main.py`
   - `backend\pipeline\verify.py`
   - `frontend\app\projects\[id]\export\page.tsx`
3. **លុប `D:\Cam_Studio\frontend\.next`** មុន​ពេល build (បើ​មិន​លុប build ចាស់​
   អាច​នៅ​តែ​បង្ហាញ​ទំព័រ​ចាស់)។
4. ក្នុង `D:\Cam_Studio` រត់៖ `.\.venv\Scripts\python.exe -m compileall backend`
5. ក្នុង `D:\Cam_Studio\frontend` រត់៖ `npm run typecheck` ហើយ `npm run build`
6. រត់ `start.ps1` ឡើង​វិញ ហើយ​ធ្វើ hard refresh ក្នុង browser (**Ctrl+Shift+R**)។

## អ្វី​ដែល​ត្រូវ​ពិនិត្យ​ក្រោយ​ដំឡើង (What to check)
1. ដំណើរការ​គម្រោង​មួយ​ឱ្យ​ចប់ (ឬ Resume គម្រោង​ដែល​មាន​ស្រាប់)។ ក្រោយ​ដំណាក់កាល
   Verify អ្នក​គួរ​ឃើញ​របាយការណ៍ "Auto-repair" ក្នុង log (ឧ. "Auto-repair 1/3")។
2. បើក​ទំព័រ Export — ចំនួន​ប្រយោគ​ដែល​នៅ​សល់​គួរ​តែ​ជា **0** ឬ​នៅ​សល់​តែ​
   ប្រយោគ​ដែល AI មិន​អាច​កែ​បាន ហើយ​ប្រយោគ​នីមួយៗ​ត្រូវ​មាន​ហេតុផល​របស់​វា។
3. ចុច "AI ពិនិត្យ និងកែបញ្ហា" — ទំព័រ​ត្រូវ​ផ្ទុក​លេខ​ថ្មី​ឡើង​វិញ​ភ្លាមៗ
   (មិន​នៅ 99.8% ទៀត​ទេ) ហើយ​បង្ហាញ​ថា​ប្រយោគ​ណា​បាន​កែ / នៅ​សល់។
4. ប្រយោគ​ដែល​នៅ​សល់ ត្រូវ​ចុច​តំណ​ទៅ Editor ហើយ​ឃើញ​តែ​ប្រយោគ​ដែល​មាន​បញ្ហា។

## ដែន​កំណត់​ដោយ​ស្មោះត្រង់ (Honest limit)
វដ្ត​នេះ​ជួសជុល​ប្រយោគ​ដែល​អាច​ជួសជុល​បាន​ដោយ​ស្វ័យប្រវត្តិ​ទាំង​អស់។
ប៉ុន្តែ​ប្រយោគ​ដែល​ពិត​ជា​មិន​ច្បាស់ (អត្ថន័យ​មិន​ច្បាស់, ឈ្មោះ, រឿងកំប្លែង)
អាច​នៅ​តែ​ត្រូវ​ការ​អ្នក​មើល​ម្តង — វា​នឹង​រង់ចាំ​ក្នុង Review queue
**ជាមួយ​នឹង​ហេតុផល​ពិត​ប្រាកដ​របស់​វា** ហើយ​**មិន​ដែល​រារាំង processing
ឬ export ទៀត​ទេ** (ប្រើ "នាំចេញទោះបីជាមានសញ្ញា" បើ​ចាំបាច់)។

## ការ​ផ្ទៀងផ្ទាត់​ក្នុង VM (Verification)
- `python3 -m compileall` លើ​ឯកសារ backend ទាំង 3 — **ជោគជ័យ** (រត់​ឡើង​វិញ​លើ​
  ឯកសារ​ដែល​បាន​ពន្លា​ពី zip, ដូចគ្នា​ទាំង​ស្រុង)។
- esbuild transform លើ `export/page.tsx` — **ជោគជ័យ** (រត់​ឡើង​វិញ​លើ​ឯកសារ​
  ដែល​បាន​ពន្លា​ពី zip)។
- Unit tests **27/27 ជោគជ័យ** (`/tmp/test_auto_repair_loop.py`, មិន​បាន​ដាក់​ក្នុង zip)៖
  លេខ​មាន​ក្បៀស និង "កន្លះ", exemptions រស់​រាន​មាន​ជីវិត​ក្រោយ verify.run,
  repair → export = 0 ប្រយោគ​ត្រូវ​បាន​បន្ថែម​សញ្ញា​ឡើង​វិញ, វដ្ត​បញ្ចប់​ក្រោយ​
  3 ដង, needs-human មាន​ហេតុផល និង​មិន​ត្រូវ​បាន​សួរ​ម្តង​ទៀត,
  fix ដែល​មិន​ផ្លាស់ប្តូរ​អត្ថបទ​ត្រូវ​បាន​រាប់​ជា​បរាជ័យ,
  verify មិន​ឈប់​លើ​ប្រយោគ​ដែល​ខ្វះ​អត្ថបទ​ខ្មែរ, ការ​កែ​ដោយ​ដៃ​លុប​ប្រវត្តិ​ជួសជុល។
- Suite ចាស់ `test_responsive_autofix.py` នៅ​តែ **36/36 ជោគជ័យ** (គ្មាន regression)។
- **មិន​អាច​ផ្ទៀងផ្ទាត់​ក្នុង VM បាន៖** `tsc` / `npm run build` / live render /
  live Gemini calls — សូម​រត់ `npm run typecheck` + `npm run build` លើ​ម៉ាស៊ីន​របស់​
  អ្នក​ក្រោយ​ដំឡើង ហើយ​បញ្ជាក់​ដោយ​ការ​ដំណើរការ​គម្រោង​ពិត​មួយ។

---
# KhmerDub — Auto-Repair Loop (English)

## The problem
After processing finishes, the export page always shows a few sentences left to fix
(e.g. quality 99.8%, 1915/1919 segments passed, 4 sentences remaining). The user
has to edit them by hand every time, and the "AI ពិនិត្យ និងកែបញ្ហា" (AI check &
fix) button never clears them for good — the problem comes back every run.

## Root causes found
1. **Verify only reported, never repaired.** The "Verify meaning" stage added
   flags to problem lines and stopped there. No step ever asked the AI to fix them.
2. **The numbers rule produced false positives.**
   - Comma amounts like "1,000" were read as "1", so "1,000" never matched "1000".
   - The Khmer word "កន្លះ" (0.5) was unknown — "មួយកន្លះ" never matched "1.5".
     The AI could fix the line correctly and the rule still re-flagged it.
3. **A successful "fix" never cleared the old flags.** When the AI fixed a line
   carrying an LLM "meaning" flag, the old flag stayed — so the line still showed
   as "remaining" even though its text was already fixed.
4. **The Export page never refreshed.** After clicking "AI ពិនិត្យ និងកែបញ្ហា"
   the page kept showing the old numbers (99.8% / 4 sentences) and never showed
   which lines were fixed or which remain and why.

## What changed
- **`backend/db.py`** — new `repair_review` table (project_id, segment_id,
  attempts, last_verdict, last_reason, needs_human, updated_at) remembering how
  many times the AI tried each line and why it could not fix it; new helpers
  `get_repair_review`, `record_repair_review`, `clear_repair_review`.
- **`backend/pipeline/verify.py`** —
  - Numbers rule fixed: `NUMBER_RE` now reads comma amounts ("1,000" = 1000),
    `CHINESE_AMOUNT_RE` reads comma Chinese amounts ("1,000万" = 10 លាន), and
    "កន្លះ" = 0.5 was added ("មួយកន្លះ" = 1.5). Genuine mismatches
    (e.g. 500万 vs 500,000) are still flagged.
  - New shared `review_flagged_segments()`: the AI reviews flagged lines in
    batches of 8 with "pass" / "fix" / "review" verdicts. "pass" verdicts are
    persisted as exemptions so later refreshes never re-add the same flags.
    A fix returning identical or invalid text counts as a failed attempt.
    A line the AI cannot fix twice is marked `needs_human` and is never
    re-asked until a human edits its text.
  - New `auto_repair_loop()`: inside the pipeline, after the Verify meaning
    stage, if flagged lines remain it runs `review_flagged_segments` and
    re-verifies, up to **3 attempts**. Lines still flagged after 3 attempts go
    to the Review queue and the job still completes **11/11 stages** — review
    never stops processing or blocks export. The loop always terminates.
  - `run()` reworked: the Verify stage now honours stored exemptions (a full
    pipeline re-run no longer re-flags AI-passed lines), and a line missing
    Khmer text is flagged `missing_translation` while the pipeline **continues**
    (previously it raised). Auto-repair runs after the LLM check (report 85→98%).
- **`backend/main.py`** — `_repair_flagged_segments` is now a thin wrapper over
  `verify.review_flagged_segments`, so the Repair button and the auto-repair
  loop share one logic; the result now includes `details` (fixed / passed /
  needs_human / skipped) for the Export page. The `/verify` endpoint calls
  `verify.run(..., auto_repair=False)` (a manual check does not start the loop).
  Editing a line's Khmer text (`patch_segment`, `refine_segment`, `refine_all`)
  clears its repair memory. `_remaining_flags_note` now appends the stored
  needs-human reason to each such line.
- **`frontend/app/projects/[id]/export/page.tsx`** — after clicking
  "AI ពិនិត្យ និងកែបញ្ហា" the page **live-refreshes** coverage + project from
  the server and shows per-line results: which lines were fixed (green), which
  were confirmed, which still need a human **with their exact reason** and a
  link to the Editor. A new "remaining lines" list shows each line with its
  flag kind (numbers / meaning / foreign script / glossary) and reason
  (up to 6 + "and N more"). The "review N remaining lines" link goes to
  `/editor?issues=1`, which filters to flagged lines only (as before).

## What did NOT change
- No feature / button / tab was removed.
- No existing Khmer text was altered (only new labels for the new behaviour).
- Never invents Khmer text, never deletes segments, never silently skips
  dialogue, never changes locked lines, never fakes progress.
- "CamDub Studio" strings from the rename zip are preserved.

## Install order (required first)
`khmerdub-export-500-fix.zip` → `khmerdub-export-autofix.zip` →
`khmerdub-responsive-autofix-voice.zip` → **this zip**.

## Install steps
1. Stop the backend and frontend (close `start.ps1` / all terminals).
2. Unzip this file and copy all 4 files into `D:\Cam_Studio\` (replace):
   - `backend\db.py`
   - `backend\main.py`
   - `backend\pipeline\verify.py`
   - `frontend\app\projects\[id]\export\page.tsx`
3. **Delete `D:\Cam_Studio\frontend\.next`** before building (otherwise the old
   build may keep showing the old page).
4. In `D:\Cam_Studio` run: `.\.venv\Scripts\python.exe -m compileall backend`
5. In `D:\Cam_Studio\frontend` run: `npm run typecheck` then `npm run build`
6. Run `start.ps1` again and hard-refresh the browser (**Ctrl+Shift+R**).

## What to check after installing
1. Run one project through processing (or Resume an existing one). After the
   Verify stage you should see an "Auto-repair" report in the log
   (e.g. "Auto-repair 1/3").
2. Open the Export page — remaining sentences should be **0**, or only lines
   the AI genuinely could not fix, each with its exact reason.
3. Click "AI ពិនិត្យ និងកែបញ្ហា" — the page must refresh its numbers immediately
   (no longer stuck at 99.8%) and show which lines were fixed / remain.
4. Remaining lines must link to the Editor and show only the problem lines.

## Honest limit
The loop fixes every automatically-fixable line. But a line that is genuinely
ambiguous (unclear meaning, a name, a joke) can still need one human look —
it will wait in the Review queue **with its exact reason** and will **never
block processing or export again** (use "នាំចេញទោះបីជាមានសញ្ញា" if needed).

## Verification in the VM
- `python3 -m compileall` on all 3 backend files — **pass** (re-run on files
  extracted from the shipped zip, byte-identical).
- esbuild transform on `export/page.tsx` — **pass** (re-run on the file
  extracted from the shipped zip).
- Unit tests **27/27 pass** (`/tmp/test_auto_repair_loop.py`, not shipped):
  comma amounts and "កន្លះ", exemptions surviving verify.run, repair →
  export = 0 re-flagged lines, loop terminating after 3 attempts,
  needs-human lines carrying reasons and never re-asked, identical-text fixes
  counted as failures, verify not stopping on missing-Khmer lines, human edits
  clearing repair memory.
- Previous suite `test_responsive_autofix.py` still **36/36 pass** (no regression).
- **Cannot verify in the VM:** `tsc` / `npm run build` / live render / live
  Gemini calls — run `npm run typecheck` + `npm run build` on your machine
  after installing and confirm with one real project run.


## Source: docs/CHANGES.md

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



