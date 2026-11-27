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
