# Editor guide

## Source: README-EDITOR.md

# KhmerDub — Editor Polish (README-EDITOR.md)

កញ្ចប់នេះធ្វើឱ្យទំព័រ **Editor** ស្អាត និងស្រួលប្រើជាងមុន ដោយមិនប្តូរមុខងារ។ វាស្ថិតនៅលើកូដ P0-fixed (`khmerdub-updated`) — សូមដំឡើង `khmerdub-updated.zip` ជាមុនសិន បើ John នៅមិនទាន់បានដំឡើងទេ រួចចម្លងកញ្ចប់នេះពីលើ។

This package polishes the **Editor** page — cleaner and easier to use, with no function changes. It builds on the P0-fixed code (`khmerdub-updated`) — install `khmerdub-updated.zip` first if you have not already, then copy this package over it.

## របៀបដំឡើង / How to install

1. **Backup** គម្រោងចាស់ជាមុនសិន (ចម្លង folder គម្រោងទុកមួយច្បាប់)។
2. Extract ZIP នេះ។
3. ចម្លង `frontend/` ទាំងអស់ទៅលើ `frontend/` ក្នុងគម្រោងរបស់ John — ជំនួសឯកសារដែលមានឈ្មោះដូចគ្នា។
4. **សំខាន់៖** `frontend/components/editor/khmerFonts.ts` គឺជាឯកសារថ្មី — ត្រូវចម្លងវាផងដែរ។ បើគ្មានវា CaptionBranding និង CreditOverlayStudio នឹង error។
5. រត់ក្នុង folder frontend៖
   ```
   npm run typecheck
   npm run build
   ```
6. ចាប់ផ្តើម app តាមធម្មតា (`start.cmd`)។

## របៀបធ្វើតេស្ត Editor / How to test the editor

1. បើក project មួយ ហើយចូលទំព័រ Editor — ពិនិត្យថា toolbar ខាងលើ, វីដេអូនៅកណ្តាល, Inspector នៅខាងស្តាំ, Timeline + បញ្ជីប្រយោគនៅខាងក្រោម មើលទៅមានរបៀបរៀបរយ។
2. ចុច Play — ពិនិត្យថា playhead ក្នុង Timeline ដើរតាមវីដេអូ ហើយ caption អានបានស្រួល។
3. កែអត្ថបទខ្មែរក្នុងប្រយោគមួយ — ពិនិត្យថា សំឡេងបកមិនឈប់ពេលកំពុងវាយ ហើយ save status បង្ហាញត្រឹមត្រូវ។
4. ស្វែងរកអត្ថបទក្នុងប្រអប់ Search ហើយត្រងតាមតួអង្គ — ពិនិត្យថាបញ្ជីប្រយោគតូចចុះត្រឹមត្រូវ។
5. បើក `?issues=1` (ឬចុចចំនួនសញ្ញា) — ពិនិត្យថាមានតែប្រយោគដែលមានសញ្ញាប៉ុណ្ណោះដែលបង្ហាញ។
6. សាកល្បង shortcuts៖ `Space` ឈប់/លេង, `J`/`L` ±10s, `M` បិទសំឡេង, `↑`/`↓` ជ្រើសប្រយោគ, `Ctrl+Enter` Refine — hint នៅ footer ខាងក្រោម។
7. បើក Inspector — ពិនិត្យថា speaker បង្ហាញឈ្មោះ voice ពិត (លែងមាន «Piseth» ខុសទៀត) និង gender ត្រឹមត្រូវ។
8. បើក CaptionBranding → Credit Studio — សាកល្បងជ្រើសរូប Logo ខុសប្រភេទ៖ ពិនិត្យថាមាន toast error លេចឡើងជំនួសឱ្យ popup `alert`។
9. ក្នុង Credit Studio tab Presets — វាយឈ្មោះ Preset ក្នុងប្រអប់ថ្មី រួចចុច «Save as my preset»៖ ពិនិត្យថារក្សាទុកបាន ហើយមាន toast បញ្ជាក់។

## បើមាន error / If something breaks

- បើ `typecheck` បរាជ័យលើ `khmerFonts` — ពិនិត្យថា `frontend/components/editor/khmerFonts.ts` ត្រូវបានចម្លងមកត្រឹមត្រូវ។
- បើមានបញ្ហាផ្សេង — ផ្ញើអត្ថបទ error ឬ screenshot មកឱ្យ Muse ដើម្បីជួសជុលបន្ត។


## Source: README-EDITOR-REDESIGN.md

# KhmerDub Editor Redesign — Install & Test Guide

## Install order (important — each package builds on the previous one)

1. Install `khmerdub-updated.zip` first (P0 backend + frontend fixes).
2. Install `khmerdub-editor-polish.zip` second (editor polish, incl. new `khmerFonts.ts`).
3. Install **this package** third: extract it, then copy its `frontend/` folder over your project's `frontend/` folder (replace the 4 files it contains):
   - `frontend/app/projects/[id]/editor/page.tsx`
   - `frontend/components/editor/Timeline.tsx`
   - `frontend/components/editor/VideoStage.tsx`
   - `frontend/app/globals.css`
4. Back up your project before replacing anything.
5. Then run in the frontend folder:
   - `npm run typecheck`
   - `npm run build`
   - Start the app as usual (`start.cmd` / `npm run dev`).

## How to test the new editor

1. Open a project → Editor. You should see one screen with no page scroll: a top bar, left/right panels, video in the center, timeline at the bottom.
2. **Top bar:** title + save status on the left; ⏮ ▶ ⏭ transport + timecode `00:12 / 05:30` in the center; zoom, Refine All, Export on the right.
3. **Play:** press Space or the ▶ button; the red playhead in the timeline should move with the video.
4. **Left panel:** "ប្រយោគ" tab — search, speaker filter, click a segment to select it; "អត្ថបទ" tab — caption/branding + credit overlay studio.
5. **Right panel:** Inspector for the selected segment — edit Khmer text, change speaker/voice, refine. Saving should still show the auto-save status in the top bar.
6. **Timeline:** click a block on V1, A1, or C1 — the segment is selected and the video seeks to it. Drag on the ruler to scrub. Use the zoom slider/buttons (0.5×–4×).
7. **Mute/Solo:** press M on the A1 header — dub audio stops and the track dims; press S — only that track plays. Same for A2 (background) and C1 (captions hide/show).
8. **Shortcuts:** Space play/pause, J/L ±10s, M mute dub, ↑/↓ select segment, Ctrl+Enter refine.
9. **Export:** the Export button in the top bar still goes to the export page; Refine All still opens its modal.

## If something looks wrong

- Layout squeezed or panels overlapping → check your screen is at least ~1280px wide (desktop editor shell) and that `globals.css` was replaced (it carries the new `.editor-panel` / `.editor-tab` classes).
- Timeline props error in `typecheck` → make sure the polish package was installed before this one (Timeline builds on the polished base).
- Any error → send the exact error text / screenshot to Muse and it will be fixed.


