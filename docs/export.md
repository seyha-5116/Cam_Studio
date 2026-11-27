# Export notes

## Source: README.md

# KhmerDub Studio

KhmerDub is a local video dubbing workspace. It can take an uploaded video or a supported video URL, transcribe speech, translate and refine subtitles, generate Khmer voice audio, edit the result, and export subtitles or video.

## Start on Windows

1. Install Python 3.10 or newer and Node.js 20 or newer.
2. Open a terminal in this folder and install the project dependencies into a local virtual environment:

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
   cd frontend
   npm ci
   cd ..
   ```

3. Double-click `start.cmd` (or run it from the terminal). On the first run it builds the web app. It checks that the backend and web app respond before opening the browser. Runtime logs are saved under `run-logs/`.
4. Open **Settings** in KhmerDub to configure Gemini, Claude, or a local Ollama model for translation and refinement. You can configure speech-to-text and voice options there too.

The app is local-first: the API listens on `127.0.0.1:8000` and the web UI on `127.0.0.1:3000`. Do not expose these development services to the public internet.

## Requirements and setup

- FFmpeg is used for audio extraction and video export. The app checks for it and reports setup guidance in the UI.
- MP4 dubbing uses the local Demucs `htdemucs` model to remove source dialogue while retaining the music/ambience stem. Long audio is separated in 60-second chunks to limit memory use. The first run downloads model weights and can take substantial time and storage; GPU inference is used when available, otherwise separation falls back to CPU. Export is blocked rather than mixing the original dialogue if a valid background stem is missing.
- The Editor video preview mutes the source video's audio and plays the separated background stem with the Khmer segment audio, so the preview does not layer Chinese dialogue under the dub.
- MP4 audio is mixed in bounded 60-second chunks. The default export keeps the source video stream and resolution, writes Khmer audio with the separated background stem, and does not burn subtitles; this avoids re-encoding a long video. SRT/VTT subtitles are included in the bundle. Changing resolution or burning subtitles requires a slower video transcode. Export files are replaced only after a successful render, and failures are reported rather than marked as success.
- Demucs is designed to suppress vocals, but no source-separation model can guarantee zero residual dialogue. Dialogue timing is aligned to transcript segment boundaries; it is not phoneme- or mouth-shape-level lip synchronization.
- Real-video speaker matching uses local SpeechBrain speaker embeddings and scikit-learn clustering. The first run downloads the public [ECAPA-TDNN speaker model](https://huggingface.co/speechbrain/spkrec-ecapa-voxceleb); inference runs locally and does not require or forward a Hugging Face access token. The app estimates gender from speech pitch and blocks voice synthesis for uncertain or unassigned speakers until their casting is verified.
- `faster-whisper` downloads the selected speech model on its first transcription. Allow enough free disk space for the model and intermediate audio.
- NVIDIA GPU users on Windows can install the CUDA runtime for Whisper and the CUDA 12.4 PyTorch wheel for Demucs into the same environment with `.\.venv\Scripts\python.exe -m pip install -r backend\requirements-gpu.txt`. Downloads are several GB and installation needs additional temporary disk space. The launcher prefers `.venv` when present. Without those libraries, automatic STT and separation fall back to CPU; Settings reports whether CUDA is active.
- Translation, refinement, and verification need a configured Gemini/Claude API key or a running Ollama model. Processing can pause before translation until one is configured.
- Use the **test range** option on the new-project page to try a short excerpt before processing a full video.
- Verify each speaker's gender in **Voice Casting** and choose the matching Khmer voice. If diarization reports an unknown speaker, the app cannot infer a character's gender from video appearance and requires this manual check.
- Checking a URL reads video details only; the app downloads it after you start processing. Source and intermediate files are stored temporarily under the operating system temp folder (`%TEMP%\\khmerdub` on Windows by default). Use **Settings → Browse drives** to select a roomier drive, then choose or create a working folder. At export, use **Save video as…** or **Save all files to folder…** to choose where finished files go on your computer. Temporary files can be deleted after a successful save and are also cleaned after the configured retention period.

## Checks

Run backend checks from `backend/`:

```powershell
python -m compileall -q .
python -m unittest discover -s tests -v
```

Run frontend checks from `frontend/`:

```powershell
npm run typecheck
npm run build
```


