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
