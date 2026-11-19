# KhmerDub — Processing Speed Upgrade (CHANGES.md)

> កំណែបង្កើនល្បឿនដំណើរការ 11 ដំណាក់កាល — ជាពិសេស Ingest (ជំហានទី 1) និង Voice synthesis (ជំហានទី 8)។
> Install AFTER `khmerdub-updated.zip` (P0 fixes). Copy `backend/*` over your `backend/`, restart the backend.

## តើអ្វីយឺត ហើយបានកែអ្វីខ្លះ / What was slow, what changed

### ជំហានទី 1 — Ingest (យឺតខ្លាំងបំផុតតាមរបាយការណ៍របស់ John: 2% បន្ទាប់ពី 2:03:21)
- `providers/media.py`: `probe()` ថ្មី — ffprobe តែម្ដងក្នុងមួយឯកសារ ហើយ cache តាម path + size + mtime (ពីមុន probe ម្តងហើយម្តងទៀត)។ `extract_audio_cached()` — បើ source ដូចគ្នា (size/mtime ដូចគ្នា) ប្រើ `full.wav` ចាស់វិញ មិន decode សារទៀតទេ។ `waveform_peaks()` អាន WAV ផ្ទាល់ មិន decode ពីរដងទេ។
- `pipeline/ingest.py`: probe តែម្ដង (ឬ 0 ដងបើ `INGEST_FAST_PATH=1` ហើយ duration ដឹងហើយ)។ ឯកសារ local មិន re-encode ទេ។ ទាញសំឡេងម្ដងជា 16 kHz mono WAV ជាមួយ progress ពិត (35–70%)។ របាយការណ៍ញឹកញាប់: 10/15/20/30/72/82/90/95/100% ជាមួយ substage និង items — លែងមើលទៅដូចជាប់នៅ 2% ទៀតហើយ។ បើទាញសំឡេងបរាជ័យ ឥឡូវរាយការណ៍ភ្លាម (ពីមុនបន្តទៅមុខស្ងាត់ៗ ហើយបរាជ័យនៅ STT)។
- ល្បឿនប៉ាន់ស្មាន: Ingest នៃវីដេអូដែលធ្លាប់ដំណើរការរួចលឌើលឿនខ្លាំង (reuse); វីដេអូថ្មីលឿនជាងមុនដោយសារតែគ្មាន probe/ decode ស្ទួន។

### ជំហានទី 2 — Separate audio
- `pipeline/separate.py`: អាន stereo WAV ម្ដងដោយ `np.memmap` (ពីមុន 2 ដងពេញ)។ Model ផ្ទុកលើ device ម្ដង (ពីមុន `model.cpu()` មុន loop)។ Balanced preset overlap 0.25 → 0.1 (~15% តិចជាង) — បើគុណភាពបំបែកធ្លាក់ចុះ សូមត្រឡប់បន្ទាត់នេះវិញ។ CUDA-first និង `fast` bypass នៅដដែល។ Progress ក្នុងមួយ chunk។
- ល្បឿនប៉ាន់ស្មាន: ~15–25% លឿនជាងមុនលើ CPU; GPU នៅតែជាកត្តាធំបំផុត។

### ជំហានទី 3 — Speech to text
- `pipeline/stt.py` + `providers/stt.py`: លុបឯកសារ WAV ក្នុងមួយ chunk និង `_slice()` ចោល — transcribe តាម window ផ្ទាល់ពី `full.wav` (គ្មាន slice + decode ទីពីរទេ)។ Model preload ម្ដងមុន loop។ P0 នៅដដែល: beam_size=1, float16 លើ CUDA, chunk 120s, Semaphore(2), timeout។
- `BatchedInferencePipeline` មិនបានបន្ថែមទេ: faster-whisper មិនមានក្នុង VM នេះ ដើម្បីផ្ទៀងផ្ទាត់ version, ហើយវានឹងជំនួស (មិនមែនបំពេញ) parallelism របស់ P0 — ត្រូវការធ្វើតេស្តលើម៉ាស៊ីនរបស់ John ជាមុន។

### ជំហានទី 4 — Diarization
- `pipeline/diarize.py`: ប្រើ `audio/full.wav` ដែលមានស្រាប់ជំនួសឱ្យទាញសំឡេងពីវីដេអូម្ដងទៀត។ Embedding cache លើ disk (`audio/diarize_embeddings.npz`, keyed by segment time + SHA1) — ដំណើរការឡើងវិញ embed តែ window ដែលផ្លាស់ប្ដូរទេ។ តក្កវិជ្ជា speaker មិនផ្លាស់ប្ដូរទេ។

### ជំហានទី 5–6 — Translate + Refine
- `pipeline/translate.py`, `pipeline/refine.py`: LLM calls ប៉ារ៉ាឡែលជាមួយ semaphore (`LLM_CONCURRENCY=4`, Ollama capped 2) ជំនួសឱ្យ sequential សុទ្ធ។ ប្រយោគចិនដូចគ្នាបកប្រែតែម្ដង (movies មានបន្ទាត់ដដែលៗច្រើន)។ Progress ក្នុងមួយ batch ជាមួយ items_done/items_total។
- `providers/llm.py` + `llm_gemini.py` / `llm_claude.py` / `llm_ollama.py`: មួយ `httpx.AsyncClient` រួមក្នុងមួយ provider (connection/TLS reuse) ជំនួសឱ្យ client ថ្មីក្នុងមួយ call។

### ជំហានទី 7 — Verify meaning
- `pipeline/verify.py`: regex pre-compile ម្ដងនៅពេល load module (ពីមុន compile ក្នុងមួយ segment)។ Glossary normalise ម្ដងក្នុងមួយ run។ Flag writes batch ក្នុងមួយ transaction។ LLM verdict រំលង segment ដែល deterministic flags បាន flag រួចហើយ។ ច្បាប់ numbers របស់ P0 នៅដដែល។

### ជំហានទី 8 — Voice synthesis (យឺតបំផុត: 1:03:43)
- `pipeline/tts.py`: `TTS_CONCURRENCY` 4 → 8 (តាម config)។ Semaphore កាន់តែក្នុង Edge network calls តែប៉ុណ្ណោះ — មិនកាន់តាម ffprobe/FFmpeg normalisation ទៀតទេ ដូច្នេះ segment បន្ទាប់ចាប់ផ្ដើមលឿនជាង។ DB checkpoints batch (`TTS_DB_BATCH_SIZE=8`) ជំនួសឱ្យ write ម្ដងក្នុងមួយ segment នៅលើ event loop។ P0 នៅដដែល: skip-and-flag, backoff 5s→120s, deadline 120s/segment, quota pause។
- ល្បឿនប៉ាន់ស្មាន: ប្រហែល 2× លឿនជាងមុនលើ network-bound jobs — តែ Edge អាច rate-limit; បើឃើញ 429 ញឹកញាប់ សូមបន្ថយ `TTS_CONCURRENCY` មក 4។

### ជំហានទី 9–10 — Voice styling / Timing
- Style គឺ no-op (report 100) — គ្មានអ្វីត្រូវកែលម្អទេ។ `pipeline/timing.py`: ffprobe ប៉ារ៉ាឡែល (`TIMING_CONCURRENCY=8`) និង duration writes batch។

### ជំហានទី 11 — Render
- `main.py`: clip duration វាស់ម្ដងមុន chunk loop (ពីមុនម្ដងក្នុងមួយ chunk 60s)។ Encoder: `h264_nvenc -preset p4 -cq 20` ពេលមាន GPU + ffmpeg build មាន NVENC, បើមិនអ៊ីចឹង `libx264 -preset veryfast -crf 20`។ Stream-copy video នៅពេលមិនត្រូវការ re-encode — នៅដដែល។

### Orchestration — `jobs.py`, `db.py`
- `jobs.py`: watchdog log-only រៀងរាល់ `STAGE_SOFT_TIMEOUT_SECONDS` (1800s) ពេល stage យឺត — មិនដែល kill ទេ។ Stage order/weights និង pause-on-LLMError/TTS-quota នៅដដែល។ Progress ញឹកញាប់ជាងមុន (per segment/batch + items)។
- `db.py`: `update_segments_batch()` និង `add_flags_batch()` ថ្មី — មួយ transaction សម្រាប់ batch ទាំងមូល។

## Config knobs ថ្មី (backend/config.py — env-overridable)

| Knob | Default | ពេលណាត្រូវបន្ថយ |
|---|---|---|
| `TTS_CONCURRENCY` | 8 | Edge 429 / quota ញឹកញាប់ → 4 |
| `LLM_CONCURRENCY` | 4 | LLM rate-limit → 2 |
| `TTS_DB_BATCH_SIZE` | 8 | កម្រត្រូវផ្លាស់ប្ដូរ |
| `TIMING_CONCURRENCY` | 8 | កម្រត្រូវផ្លាស់ប្ដូរ |
| `INGEST_FAST_PATH` | on (1) | បិទ (0) បើចង់ probe រាល់ដង |
| `RENDER_HWACCEL` | auto | `off` ដើម្បីបង្ខំ libx264 |
| `STAGE_SOFT_TIMEOUT_SECONDS` | 1800 | Log តែប៉ុណ្ណោះ |

## អ្វីដែលមិនបានផ្លាស់ប្ដូរ / Not changed
- Stage order, stage weights, DB schema, API endpoints, P0 fixes (skip-and-flag, override_coverage, numbers rule, beam_size=1, float16, CHUNK_SECONDS=120, backoff) — ទាំងអស់នៅដដែល។
- 2 tests ចាស់នៅតែ stale តាមការរចនា (ដូចក្នុង P0): `test_partial_synthesis_failure_fails_the_stage` និង `test_synthesis_retries_transient_edge_failures`។ 2 tests ត្រូវបានធ្វើបច្ចុប្បន្នភាពឱ្យត្រូវនឹងឥរិយាបថថ្មី (dedup → 1 LLM call; TTS semaphore វាស់លើ Edge calls)។
- `BatchedInferencePipeline` មិនបានបន្ថែម (សូមមើលជំហានទី 3)។ `tts_edge.last_error` នៅជា module global។

## ការផ្ទៀងផ្ទាត់ / Verification
- `python3 -m compileall -q` លើឯកសារទាំង 21 ដែលបានផ្លាស់ប្ដូរ — ឆ្លង។
- Diff បានអានទាំងអស់ធៀបនឹង P0/base; `db.py` ត្រូវបានត្រឡប់ទៅ CRLF វិញដើម្បីកុំឱ្យ diff ពេញឯកសារ។
- មិនបានរត់ end-to-end ទេ (VM នេះគ្មាន torch/faster-whisper/demucs/speechbrain/httpx) និងមិនបានរត់ full unit tests (deps ខ្វះ)។ ល្បឿនខាងលើគឺជាការប៉ាន់ស្មានពីការលុបការងារស្ទួន — John ត្រូវតែវាស់ពេលវេលាពិតលើ clip ដូចគ្នាមុន/ក្រោយ (សូមមើល README-PROCESSING.md)។
