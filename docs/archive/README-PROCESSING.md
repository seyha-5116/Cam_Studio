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
