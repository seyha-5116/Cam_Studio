# README-UPGRADE.md — How to install the KhmerDub rebuild

> របៀបដាក់ឯកសារដែលបានកែលម្អចូលក្នុងគម្រោងរបស់ John។
> How to install the rebuilt files into John's project.

## 1. Backup first / បម្រុងទុកជាមុនសិន

```powershell
# In your project root (the folder containing frontend/ and backend/)
Copy-Item frontend -Destination frontend-backup-2026-11-19 -Recurse
Copy-Item backend -Destination backend-backup-2026-11-19 -Recurse
```

## 2. Replace files / ជំនួសឯកសារ

Unzip `khmerdub-updated.zip` (or the two separate zips) and copy:

```powershell
# Frontend — copy over your frontend/ folder (same structure)
Copy-Item khmerdub-updated\frontend\* -Destination frontend\ -Recurse -Force

# Backend — copy over your backend/ folder (same structure)
Copy-Item khmerdub-updated\backend\* -Destination backend\ -Recurse -Force
```

Or on the file manager: open the `frontend` folder in the zip and drag its contents into your project's `frontend` folder (overwrite when asked); do the same for `backend`.

**Delete one file (important):**

```powershell
Remove-Item frontend\components\CursorGlow.tsx
```

It was dead code (never imported). If your editor still shows an import of it anywhere, delete that import line too — but the updated code contains no such import.

**Do NOT copy** `node_modules`, `.next`, `__pycache__`, `.env`, videos, or your old `.bak` files — none of those are in this package.

## 3. Test / សាកល្បង

### Frontend (in `frontend/`)

```powershell
npm ci
npm run typecheck
npm run build
```

`npm run typecheck` was **not** run during the rebuild (no `node_modules` in the build VM), so run it first and report any error — the changes were verified by manual review and prop matching only.

### Backend (in `backend/`)

```powershell
python -m compileall -q .
python -m unittest discover -s tests -v
```

`python -m compileall` passed on all 10 changed files during the rebuild. The unit suite could **not** run in the build VM (FastAPI/`starlette` not installed) — run it on your machine.

**Note:** 2 existing tests are stale by design and will fail until updated (see CHANGES.md): the TTS retry-delay test (now `[5.0, 10.0]` instead of `[1.0, 2.0]`) and the `_faster_rate("+8%")` test (now `"+38%"` instead of `"+50%"`).

### Run the app (unchanged)

```powershell
start.cmd
```

Then open the UI on http://127.0.0.1:3000/ as before. Check Settings to confirm whether CUDA is active if you installed the GPU requirements.

## 4. What to verify in the app / អ្វីដែលត្រូវពិនិត្យ

1. **Editor framing:** open a 9:16 video in the editor — the stage should now keep the correct ratio instead of stretching.
2. **Typing while previewing:** type in a segment while the dub is playing — playback should no longer stutter/stop.
3. **Timeline:** play the video — the playhead should now move with the video; zoom in and check the time ticks line up.
4. **Upload:** try a file over 2GB (or a `.exe`) — it should now be rejected with an error instead of failing later.
5. **Story title:** if title generation stalls, polling stops after ~75s with a retry button.
6. **Processing:** a project that used to fail at 79% in Voice synthesis should now finish with failed segments flagged as `tts_failed` (visible in the editor) instead of failing the whole job — retry those segments individually.
7. **Export:** on the Export page, a project at 96.9% with flagged sentences should no longer be a dead end — the backend now accepts `override_coverage: true`. **The export-page checkbox that sends it is NOT in this package yet** — until it is added, the gate still blocks from the UI. Ask Muse to add the checkbox, or use the API directly with `override_coverage: true`.
8. **STT speed:** on GPU, transcription should use `large-v3-turbo` / `float16` with 120s chunks in parallel (2 at a time); on CPU it stays on `small` / `int8`.

## 5. Still missing / អ្វីដែលមិនទាន់មាន

These files were **not** provided and therefore **not** changed — they are still needed for a full verification and for the remaining frontend fixes (export override checkbox, TTS failed-segments retry button, `gold-*` Tailwind classes, token values):

- `frontend/lib/` — `api.ts`, `types.ts`, `utils.ts`, `editorDesign.ts`, `meta.ts`, `title.ts`
- `frontend/stores/useEditorStore.ts`
- `frontend/styles/tokens.css`
- `frontend/package.json`, `next.config.*`, `tsconfig.json`, `tailwind.config.*`

If John sends those, Muse can finish the export override checkbox and the failed-segments retry UI, and verify the `gold-*` classes and CSS tokens.

## 6. GPU reminder / ការរំលឹកអំពី GPU

GPU speedups only apply if the machine has an NVIDIA GPU **and** the GPU requirements are installed:

```powershell
.\.venv\Scripts\python.exe -m pip install -r backend\requirements-gpu.txt
```

Without them the app falls back to CPU automatically (Settings shows whether CUDA is active).
