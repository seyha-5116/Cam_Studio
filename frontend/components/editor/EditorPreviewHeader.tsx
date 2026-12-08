"use client";

/**
 * Editor preview header (Phase 4 of the editor UI rebuild).
 *
 * The ONE place for preview framing: frame ratio, fit and zoom. It drives
 * the same EditorDesign fields (frameRatio, videoFit, videoZoom) that
 * VideoStage's own header used to drive, through the page's existing
 * `updateDesign` (onDesignChange) — no new video pipeline, no new state.
 * VideoStage hides its own header when the page renders this one
 * (`hideHeader`), so there is exactly one zoom/fit control.
 *
 * Visible Khmer labels come from `lib/i18n` (section "editor"); English
 * appears only in `title` tooltips, per the Khmer-first rule.
 */

import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";

import { t } from "@/lib/i18n";
import type { EditorDesign } from "@/lib/editorDesign";

const FRAME_RATIOS = ["source", "16:9", "9:16", "1:1", "4:5"] as const;

export function EditorPreviewHeader({
  design,
  onDesignChange,
}: {
  design: EditorDesign;
  onDesignChange: (patch: Partial<EditorDesign>) => void;
}) {
  // Same zoom bounds VideoStage used: "cover" never goes below 100%,
  // "contain" goes down to 50%, both cap at 200%.
  const zoomMin = design.videoFit === "cover" ? 1 : 0.5;
  const zoomPct = Math.round(design.videoZoom * 100);
  return (
    <div
      className="editor-preview-header"
      role="group"
      aria-label={t("editor", "previewTitle")}
    >
      <span className="editor-preview-title">
        <span className="font-khmer">{t("editor", "previewOriginal")}</span>
        <span className="editor-preview-title-en">Original source</span>
      </span>
      <div
        className="editor-preview-group"
        role="group"
        aria-label={t("editor", "frameRatio")}
      >
        <span className="editor-preview-group-label font-khmer">
          {t("editor", "frameRatio")}
        </span>
        {FRAME_RATIOS.map((ratio) => (
          <button
            key={ratio}
            type="button"
            onClick={() => onDesignChange({ frameRatio: ratio })}
            aria-pressed={design.frameRatio === ratio}
            className="editor-preview-seg"
            title={
              ratio === "source"
                ? "ស៊ុមដើម (Source frame)"
                : `ស៊ុម ${ratio} (Frame ${ratio})`
            }
          >
            {ratio === "source" ? t("editor", "frameRatioOriginal") : ratio}
          </button>
        ))}
      </div>
      <div
        className="editor-preview-group"
        role="group"
        aria-label={t("editor", "fitLabel")}
      >
        {(["contain", "cover"] as const).map((fit) => (
          <button
            key={fit}
            type="button"
            onClick={() =>
              onDesignChange({
                videoFit: fit,
                videoZoom:
                  fit === "cover"
                    ? Math.max(1, design.videoZoom)
                    : design.videoZoom,
              })
            }
            aria-pressed={design.videoFit === fit}
            className="editor-preview-seg"
            title={fit === "contain" ? "Fit all (សមទាំងមូល)" : "Fill frame (បំពេញស៊ុម)"}
          >
            {fit === "contain"
              ? t("editor", "fitContain")
              : t("editor", "fitCover")}
          </button>
        ))}
      </div>
      <div className="editor-preview-zoom">
        <button
          type="button"
          onClick={() =>
            onDesignChange({
              videoZoom: Math.max(
                zoomMin,
                Math.round((design.videoZoom - 0.1) * 10) / 10,
              ),
            })
          }
          aria-label={t("editor", "zoomOut")}
          title={`${t("editor", "zoomOut")} (Zoom out)`}
          disabled={design.videoZoom <= zoomMin}
          className="editor-preview-icon-btn"
        >
          <ZoomOut size={14} />
        </button>
        <input
          aria-label={t("editor", "previewZoom")}
          type="range"
          min={zoomMin * 100}
          max="200"
          step="5"
          value={zoomPct}
          onChange={(event) =>
            onDesignChange({ videoZoom: Number(event.target.value) / 100 })
          }
          className="editor-preview-zoom-slider"
        />
        <button
          type="button"
          onClick={() =>
            onDesignChange({
              videoZoom: Math.min(
                2,
                Math.round((design.videoZoom + 0.1) * 10) / 10,
              ),
            })
          }
          aria-label={t("editor", "zoomIn")}
          title={`${t("editor", "zoomIn")} (Zoom in)`}
          className="editor-preview-icon-btn"
        >
          <ZoomIn size={14} />
        </button>
        <span className="editor-preview-zoom-value tabular-nums">
          {zoomPct}%
        </span>
        <button
          type="button"
          onClick={() =>
            onDesignChange({
              videoZoom: 1,
              videoFit: "contain",
              frameRatio: "source",
            })
          }
          aria-label={t("editor", "resetFraming")}
          title={`${t("editor", "resetFraming")} (Reset framing)`}
          className="editor-preview-icon-btn"
        >
          <RotateCcw size={13} />
        </button>
      </div>
    </div>
  );
}
