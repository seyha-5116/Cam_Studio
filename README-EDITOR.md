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
