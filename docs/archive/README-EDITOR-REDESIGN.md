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
