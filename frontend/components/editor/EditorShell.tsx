"use client";

/**
 * Editor shell components (Phase 2 of the editor UI rebuild).
 *
 * Presentational components for the new grid shell. They render the EXISTING
 * editor behaviour — no handler, API or data-model changes here. The page
 * (`app/projects/[id]/editor/page.tsx`) wires them to the existing state and
 * handlers.
 *
 * Visible Khmer labels come from `lib/i18n` (section "editor"); English
 * appears only in `title` tooltips, per the Khmer-first rule.
 *
 * Components:
 * - EditorTransportBar — the ONE place for transport (prev / play / next +
 *   timecode + dub mute) AND for playback speed + dub/background volume
 *   (Phase 4). Speed, volumes and mutes live in the shell store
 *   (useEditorShellStore) and are passed down to VideoStage, which applies
 *   them to the video, background and dub audio elements.
 * - EditorToolsRail — the ONE primary place for Verify / Refine All (plus
 *   Captions, Credit/Logo, Glossary). Export is NOT here (top bar only).
 * - EditorActionBar — TTS engine, Generate voice (selected line) +
 *   Generate N missing (Phase 6, P2 counts.missing), ready progress,
 *   Recap shortcut to Verify (Phase 6, same runVerify), Fix Lines, zoom slider
 *   (Phase 7: the slider and the Timeline's own zoom buttons share the
 *   page zoom — one source of truth, no zoom state in the Timeline).
 * - EditorStatusBar — selected-line info, background job + cancel (or the
 *   translation quality + report link when idle), counts from
 *   selectEditorCounts, shortcuts help. (v3 step 2: the middle is the ONE
 *   place for the running job, with a cancel button for the bulk voice
 *   run; the right side no longer repeats the busy state.)
 * - NotificationBell — the toast log (newest-first, times, kind labels,
 *   per-entry actions, copy-details; closes on Escape / outside click).
 *   Lives in the TOP BAR since v3 step 3 (it was in the status bar).
 * - EditorSplitter — pointer-drag splitter; writes the CSS variable on the
 *   shell root directly during drag (no React re-render per frame) and
 *   commits to the store on release.
 * - PanelHeader — visible panel header with a title.
 */

import Link from "next/link";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import {
  AlertTriangle,
  Bell,
  BookOpen,
  Captions,
  CheckCircle2,
  CircleHelp,
  Copy,
  Image,
  Info,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Trash2,
  Volume2,
  VolumeX,
  Wand2,
  X,
} from "lucide-react";

import { useToast } from "@/components/ToastProvider";
import { EditorShortcutsSheet } from "./EditorPhase8";
import {
  EDITOR_COUNT_DEFS,
  EDITOR_COUNT_OVERLAP_NOTE,
} from "@/lib/editorCounts";
import { t } from "@/lib/i18n";
import { PLAYBACK_RATES } from "@/lib/editorTokens";
import type { Segment } from "@/lib/types";
import { cn, formatTime } from "@/lib/utils";

// ── PanelHeader ────────────────────────────────────────────────────────────

export function PanelHeader({
  title,
  children,
  className,
}: {
  title: string;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("editor-shell-panel-header", className)}>
      <span className="editor-shell-panel-title">{title}</span>
      {children ? (
        <span className="editor-shell-panel-header-actions">{children}</span>
      ) : null}
    </div>
  );
}

// ── Transport bar ──────────────────────────────────────────────────────────

export function EditorTransportBar({
  isPlaying,
  onTogglePlay,
  onPrev,
  onNext,
  time,
  duration,
  mutedDub,
  onToggleMuteDub,
  playbackRate,
  onPlaybackRateChange,
  dubVolume,
  onDubVolumeChange,
  mutedBackground,
  onToggleMuteBackground,
  backgroundVolume,
  onBackgroundVolumeChange,
  hasBackgroundAudio,
}: {
  isPlaying: boolean;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  time: number;
  duration: number;
  mutedDub: boolean;
  onToggleMuteDub: () => void;
  /** Playback speed (Phase 4). 1 = normal. Drives the video, background
   *  and dub audio elements through VideoStage. */
  playbackRate?: number;
  onPlaybackRateChange?: (rate: number) => void;
  /** Dub-track volume 0–1 (Phase 4, lifted from VideoStage). */
  dubVolume?: number;
  onDubVolumeChange?: (volume: number) => void;
  mutedBackground?: boolean;
  onToggleMuteBackground?: () => void;
  /** Background-music volume 0–1 (Phase 4, lifted from VideoStage). */
  backgroundVolume?: number;
  onBackgroundVolumeChange?: (volume: number) => void;
  /** Hide the background group when the project has no background track. */
  hasBackgroundAudio?: boolean;
}) {
  return (
    <div
      className="editor-transport"
      role="group"
      aria-label={t("editor", "transportGroup")}
    >
      <button
        type="button"
        onClick={onPrev}
        className="editor-transport-btn"
        aria-label={t("editor", "prevLine")}
        title={`${t("editor", "prevLine")} (Previous line — ↑)`}
      >
        <SkipBack size={16} />
      </button>
      <button
        type="button"
        onClick={onTogglePlay}
        className="editor-transport-btn editor-transport-play"
        aria-label={isPlaying ? t("editor", "pause") : t("editor", "play")}
        title={isPlaying ? `${t("editor", "pause")} (Space)` : `${t("editor", "play")} (Space)`}
      >
        {isPlaying ? <Pause size={16} /> : <Play size={16} />}
      </button>
      <button
        type="button"
        onClick={onNext}
        className="editor-transport-btn"
        aria-label={t("editor", "nextLine")}
        title={`${t("editor", "nextLine")} (Next line — ↓)`}
      >
        <SkipForward size={16} />
      </button>
      <span className="editor-transport-time tabular-nums">
        {formatTime(time)} / {formatTime(duration)}
      </span>
      <label className="editor-transport-speed">
        <span className="editor-transport-speed-label font-khmer">{t("editor", "playbackSpeed")}</span>
        <select
          value={playbackRate ?? 1}
          onChange={(event) => onPlaybackRateChange?.(Number(event.target.value))}
          aria-label={`${t("editor", "playbackSpeed")} (Playback speed)`}
          disabled={!onPlaybackRateChange}
        >
          {PLAYBACK_RATES.map((rate) => (
            <option key={rate} value={rate}>
              {rate}×
            </option>
          ))}
        </select>
      </label>
      <div className="editor-transport-volumes" role="group" aria-label={t("editor", "volumeGroup")}>
        <div className="editor-transport-volume">
          <button
            type="button"
            onClick={onToggleMuteDub}
            className="editor-transport-btn editor-transport-volume-mute"
            aria-pressed={mutedDub}
            aria-label={mutedDub ? t("editor", "unmuteDub") : t("editor", "muteDub")}
            title={mutedDub ? `${t("editor", "unmuteDub")} (Unmute dub — M)` : `${t("editor", "muteDub")} (Mute dub — M)`}
          >
            {mutedDub ? <VolumeX size={15} /> : <Volume2 size={15} />}
          </button>
          <span className="editor-transport-volume-label font-khmer">{t("editor", "dubVolume")}</span>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round((dubVolume ?? 1) * 100)}
            onChange={(event) => onDubVolumeChange?.(Number(event.target.value) / 100)}
            disabled={mutedDub || !onDubVolumeChange}
            aria-label={`${t("editor", "dubVolume")} (Dub volume)`}
            className="editor-transport-volume-slider"
          />
          <span className="editor-transport-volume-value tabular-nums">
            {Math.round((dubVolume ?? 1) * 100)}%
          </span>
        </div>
        {hasBackgroundAudio ? (
          <div className="editor-transport-volume">
            <button
              type="button"
              onClick={onToggleMuteBackground}
              className="editor-transport-btn editor-transport-volume-mute"
              aria-pressed={mutedBackground}
              aria-label={mutedBackground ? t("editor", "unmuteBackground") : t("editor", "muteBackground")}
              title={mutedBackground ? `${t("editor", "unmuteBackground")} (Unmute background)` : `${t("editor", "muteBackground")} (Mute background)`}
            >
              {mutedBackground ? <VolumeX size={15} /> : <Volume2 size={15} />}
            </button>
            <span className="editor-transport-volume-label font-khmer">{t("editor", "backgroundVolume")}</span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round((backgroundVolume ?? 0.12) * 100)}
              onChange={(event) => onBackgroundVolumeChange?.(Number(event.target.value) / 100)}
              disabled={mutedBackground || !onBackgroundVolumeChange}
              aria-label={`${t("editor", "backgroundVolume")} (Background music volume)`}
              className="editor-transport-volume-slider"
            />
            <span className="editor-transport-volume-value tabular-nums">
              {Math.round((backgroundVolume ?? 0.12) * 100)}%
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ── Tools rail ─────────────────────────────────────────────────────────────

function RailButton({
  icon,
  label,
  hint,
  badge,
  disabled,
  busy,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  hint: string;
  badge?: number;
  disabled?: boolean;
  busy?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="editor-rail-btn"
      title={hint}
      aria-label={label}
    >
      <span className="editor-rail-icon" aria-hidden="true">
        {busy ? <Loader2 size={18} className="animate-spin" /> : icon}
      </span>
      <span className="editor-rail-label">{label}</span>
      {typeof badge === "number" && badge > 0 ? (
        <span className="editor-rail-badge" aria-label={`${badge}`}>
          {badge}
        </span>
      ) : null}
    </button>
  );
}

export function EditorToolsRail({
  onCaptions,
  onCredit,
  onGlossary,
  glossaryCount,
  onVerify,
  verifying,
  onRefineAll,
}: {
  onCaptions: () => void;
  onCredit: () => void;
  onGlossary: () => void;
  glossaryCount: number;
  onVerify: () => void;
  verifying: boolean;
  onRefineAll: () => void;
}) {
  return (
    <nav className="editor-tools-rail" aria-label={t("editor", "tools")}>
      <RailButton
        icon={<Captions size={18} />}
        label={t("editor", "railCaptions")}
        hint="Captions & Branding"
        onClick={onCaptions}
      />
      <RailButton
        icon={<Image size={18} />}
        label={t("editor", "railCredit")}
        hint="Credit / Logo"
        onClick={onCredit}
      />
      <RailButton
        icon={<BookOpen size={18} />}
        label={t("editor", "railGlossary")}
        hint="Glossary"
        badge={glossaryCount}
        onClick={onGlossary}
      />
      <RailButton
        icon={<ShieldCheck size={18} />}
        label={t("editor", "railVerify")}
        hint="Verify meaning"
        disabled={verifying}
        busy={verifying}
        onClick={onVerify}
      />
      <RailButton
        icon={<Wand2 size={18} />}
        label={t("editor", "railRefine")}
        hint="Refine all"
        onClick={onRefineAll}
      />
    </nav>
  );
}

// ── Action bar ─────────────────────────────────────────────────────────────

export function EditorActionBar({
  onGenerate,
  generateDisabled,
  generateBusy,
  generateTitle,
  missingCount,
  bulkGenerating,
  bulkGenDone,
  bulkGenTotal,
  regenBusy,
  onGenerateMissing,
  onRecap,
  verifying,
  readyCount,
  total,
  flaggedCount,
  issuesOnly,
  onToggleFixLines,
  zoom,
  onZoomChange,
}: {
  onGenerate: () => void;
  generateDisabled: boolean;
  generateBusy: boolean;
  generateTitle: string;
  /** P2 counts.missing (total − ready) — the "Generate N missing" scope. */
  missingCount: number;
  /** True while the bulk "generate missing" run is in progress. */
  bulkGenerating: boolean;
  /** Lines processed so far in the bulk run — every finished attempt
   *  (success + failure), a real count, not an estimate. */
  bulkGenDone: number;
  /** Lines the bulk run will process (missing minus locked). */
  bulkGenTotal: number;
  /** True while any single-line regeneration is running. */
  regenBusy: boolean;
  /** Run regenerateTts once per missing (unlocked) line, sequentially. */
  onGenerateMissing: () => void;
  /** Recap — a labelled shortcut to Verify (calls the same runVerify). */
  onRecap: () => void;
  verifying: boolean;
  readyCount: number;
  total: number;
  flaggedCount: number;
  issuesOnly: boolean;
  onToggleFixLines: () => void;
  zoom: number;
  onZoomChange: (zoom: number) => void;
}) {
  const pct = total > 0 ? Math.round((readyCount / total) * 100) : 0;
  const countsTitle = [
    EDITOR_COUNT_DEFS.ready,
    EDITOR_COUNT_DEFS.total,
    EDITOR_COUNT_DEFS.missing,
    EDITOR_COUNT_OVERLAP_NOTE,
  ].join("\n");
  const missingTitle = [
    `${t("editor", "generateMissingTitle")} (Generate voice for every line with no voice yet)`,
    EDITOR_COUNT_DEFS.missing,
    t("editor", "generateMissingLockedNote"),
    EDITOR_COUNT_OVERLAP_NOTE,
  ].join("\n");
  return (
    <div className="editor-area-actionbar">
      <span
        className="editor-chip"
        title="TTS provider — Edge TTS"
      >
        <Volume2 size={12} aria-hidden="true" />
        Edge TTS
      </span>
      <button
        type="button"
        onClick={onGenerate}
        disabled={generateDisabled}
        className="btn btn-primary btn-sm"
        title={generateTitle}
      >
        {generateBusy ? (
          <Loader2 size={13} className="animate-spin" aria-hidden="true" />
        ) : (
          <RefreshCw size={13} aria-hidden="true" />
        )}
        {t("editor", "generateVoice")}
      </button>
      <button
        type="button"
        onClick={onGenerateMissing}
        disabled={bulkGenerating || generateBusy || regenBusy || missingCount === 0}
        className="btn btn-soft btn-sm"
        title={missingTitle}
      >
        {bulkGenerating ? (
          <Loader2 size={13} className="animate-spin" aria-hidden="true" />
        ) : (
          <RefreshCw size={13} aria-hidden="true" />
        )}
        <span className="font-khmer">{t("editor", "generateMissing")}</span>
        <span className="editor-action-count tabular-nums">{missingCount}</span>
      </button>
      {bulkGenerating ? (
        <span className="editor-action-bulk-progress tabular-nums" role="status">
          <Loader2 size={13} className="animate-spin" aria-hidden="true" />
          {t("editor", "bulkGenerating")} {bulkGenDone}/{bulkGenTotal}
        </span>
      ) : null}
      <div
        className="editor-progress"
        title={countsTitle}
        role="status"
        aria-label={`${readyCount} នៃ ${total} ប្រយោគមានសំឡេងរួចរាល់`}
      >
        <div className="editor-progress-track" aria-hidden="true">
          <div
            className="editor-progress-fill"
            style={{ width: `${pct}%` }}
          />
        </div>
        <span className="editor-progress-text tabular-nums">
          {readyCount}/{total} ready
        </span>
      </div>
      <button
        type="button"
        onClick={onRecap}
        disabled={verifying}
        className="btn btn-soft btn-sm"
        title={`${t("editor", "recapTitle")} (Recap — Verify shortcut: this button calls runVerify, the same handler as Verify in the tools rail)`}
        aria-label={`${t("editor", "recapLabel")} (Recap — Verify shortcut)`}
      >
        {verifying ? (
          <Loader2 size={13} className="animate-spin" aria-hidden="true" />
        ) : (
          <ShieldCheck size={13} aria-hidden="true" />
        )}
        <span className="font-khmer">{t("editor", "recapLabel")}</span>
        <span className="editor-action-recap-tag">→ Verify</span>
      </button>
      <button
        type="button"
        onClick={onToggleFixLines}
        className={cn("btn btn-sm", issuesOnly ? "btn-primary" : "btn-soft")}
        aria-pressed={issuesOnly}
        title={`${EDITOR_COUNT_DEFS.flagged}\n${EDITOR_COUNT_DEFS.needsRetry}`}
      >
        <AlertTriangle size={13} aria-hidden="true" />
        {issuesOnly ? t("editor", "showAll") : t("editor", "fixLines")}
        {!issuesOnly && flaggedCount > 0 ? (
          <span className="editor-action-badge">{flaggedCount}</span>
        ) : null}
      </button>
      <span className="editor-action-spacer" aria-hidden="true" />
      <label
        className="editor-zoom"
        title="Timeline zoom — មួយកន្លែងជាមួយប៊ូតុងពង្រីករបស់ Timeline (One zoom: this slider and the Timeline's own zoom buttons share the page zoom)"
      >
        <span className="editor-zoom-label">{t("editor", "zoom")}</span>
        <input
          type="range"
          min={0.5}
          max={4}
          step={0.25}
          value={zoom}
          onChange={(event) => onZoomChange(Number(event.target.value))}
          aria-label={t("editor", "zoom")}
        />
        <span className="editor-zoom-value tabular-nums">
          {Math.round(zoom * 100)}%
        </span>
      </label>
    </div>
  );
}

// ── Status bar ─────────────────────────────────────────────────────────────

const SHORTCUTS_TITLE = [
  "គ្រាប់ចុចកាត់ (Keyboard shortcuts)",
  "Space — លេង / ផ្អាក",
  "J / L — ថយ / ទៅមុខ 10 វិនាទី",
  "M — បិទ / បើកសំឡេងឌូប",
  "↑ / ↓ — ប្រយោគមុន / បន្ទាប់",
  "Ctrl+Enter — Refine ប្រយោគដែលបានជ្រើស",
].join("\n");

// ── Notification bell + log (top bar, v3 step 3) ─────────────────────────

/**
 * The ONE place for the notification log: bell button + panel with the
 * toast history (newest first). Moved from the status bar to the top bar
 * in v3 step 3 — the panel opens DOWN from the bell (see the topbar
 * override in editor-shell.css).
 */
export function NotificationBell() {
  const { log, clearLog } = useToast();
  const [logOpen, setLogOpen] = useState(false);
  const bellRef = useRef<HTMLButtonElement | null>(null);
  const logPanelRef = useRef<HTMLDivElement | null>(null);
  const errorCount = log.filter((entry) => entry.kind === "error").length;
  // Newest first: the log stores toasts in the order they fired (oldest
  // first); the panel shows the latest at the top.
  const orderedLog = useMemo(() => [...log].reverse(), [log]);
  // The log closes on Escape and on outside click, and focus returns to
  // the bell.
  useEffect(() => {
    if (!logOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        !bellRef.current?.contains(target) &&
        !logPanelRef.current?.contains(target)
      ) {
        setLogOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setLogOpen(false);
        bellRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [logOpen]);
  const copyEntry = (entry: {
    title?: string;
    message: string;
    details?: string;
  }) => {
    const text = [entry.title, entry.message, entry.details]
      .filter(Boolean)
      .join("\n");
    if (navigator.clipboard) navigator.clipboard.writeText(text);
  };

  return (
    <span className="editor-bell-wrap">
      <button
        ref={bellRef}
        type="button"
        onClick={() => setLogOpen((open) => !open)}
        className="editor-bell-btn"
        aria-haspopup="dialog"
        aria-expanded={logOpen}
        aria-label={t("editor", "logTitle")}
        title={`${t("editor", "logTitle")} (Notification log — errors and toasts)`}
      >
        <Bell size={15} aria-hidden="true" />
        {errorCount > 0 ? (
          <span className="editor-bell-badge">{errorCount}</span>
        ) : null}
      </button>
      {logOpen ? (
        <div
          ref={logPanelRef}
          className="editor-notif-log"
          role="log"
          aria-label={t("editor", "logTitle")}
        >
          <div className="editor-notif-log-header">
            <span>{t("editor", "logTitle")}</span>
            <span className="editor-notif-log-header-actions">
              <button
                type="button"
                onClick={clearLog}
                className="editor-notif-log-clear"
                title={`${t("editor", "clearLog")} (Clear log)`}
              >
                <Trash2 size={12} aria-hidden="true" />
                {t("editor", "clearLog")}
              </button>
              <button
                type="button"
                onClick={() => setLogOpen(false)}
                className="editor-notif-log-close"
                aria-label={t("editor", "logClose")}
                title={`${t("editor", "logClose")} (Close — Esc)`}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          </div>
          {log.length === 0 ? (
            <p className="editor-notif-log-empty">
              {t("editor", "logEmpty")}
            </p>
          ) : (
            <ul className="editor-notif-log-list">
              {orderedLog.map((entry) => (
                <li key={entry.id} className="editor-notif-log-item">
                  <span aria-hidden="true">
                    {entry.kind === "error" ? (
                      <AlertTriangle size={13} />
                    ) : entry.kind === "success" ? (
                      <CheckCircle2 size={13} />
                    ) : (
                      <Info size={13} />
                    )}
                  </span>
                  <span className="editor-notif-log-text">
                    <span className="editor-notif-log-meta">
                      <span className="editor-notif-log-kind">
                        {entry.kind === "error"
                          ? t("editor", "logKindError")
                          : entry.kind === "success"
                            ? t("editor", "logKindSuccess")
                            : t("editor", "logKindInfo")}
                      </span>
                      <span className="editor-notif-log-time tabular-nums">
                        {typeof entry.at === "number"
                          ? new Date(entry.at).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                              second: "2-digit",
                              hour12: false,
                            })
                          : ""}
                      </span>
                    </span>
                    <span className="editor-notif-log-title">
                      {entry.title}
                    </span>
                    {entry.message ? (
                      <span className="editor-notif-log-message">
                        {entry.message}
                      </span>
                    ) : null}
                    {entry.details ? (
                      <span className="editor-notif-log-details">
                        {entry.details}
                      </span>
                    ) : null}
                    {entry.action || entry.details ? (
                      <span className="editor-notif-log-actions">
                        {entry.action ? (
                          <button
                            type="button"
                            onClick={() => entry.action?.onClick()}
                            className="editor-notif-log-action-btn"
                          >
                            {entry.action.label}
                          </button>
                        ) : null}
                        {entry.details ? (
                          <button
                            type="button"
                            onClick={() => copyEntry(entry)}
                            className="editor-notif-log-action-btn"
                            title={`${t("editor", "logCopyDetails")} (Copy details)`}
                          >
                            <Copy size={11} aria-hidden="true" />
                            {t("editor", "logCopyDetails")}
                          </button>
                        ) : null}
                      </span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </span>
  );
}

// ── Status bar ─────────────────────────────────────────────────────────────

/**
 * 28px status bar (v3 step 2): left = selected line, middle = the running
 * background job with a cancel button (bulk voice generation) or, when
 * idle, the translation quality + report link; right = the single counts
 * line from selectEditorCounts + shortcuts help. The busy state lives in
 * the middle ONLY — the right side no longer repeats it.
 */
export function EditorStatusBar({
  selected,
  readyCount,
  total,
  needsRetryCount,
  flaggedCount,
  lockedCount,
  refinedCount,
  speakersCount,
  coverage,
  flagsCount,
  projectId,
  verifying,
  bulkGenerating,
  bulkGenDone,
  bulkGenTotal,
  onCancelBulkGen,
}: {
  selected?: Segment | null;
  readyCount: number;
  total: number;
  needsRetryCount: number;
  flaggedCount: number;
  lockedCount: number;
  refinedCount: number;
  speakersCount: number;
  coverage: number;
  flagsCount: number;
  projectId: string;
  /** True while runVerify is running — shown as the middle job. */
  verifying?: boolean;
  /** True while the bulk generate-missing run is going. */
  bulkGenerating?: boolean;
  /** Lines processed so far in the bulk run (real done/total). */
  bulkGenDone?: number;
  /** Lines the bulk run will process. */
  bulkGenTotal?: number;
  /** Cancel the bulk voice run (takes effect between lines). */
  onCancelBulkGen?: () => void;
}) {
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const helpRef = useRef<HTMLButtonElement | null>(null);
  const closeShortcuts = () => {
    setShortcutsOpen(false);
    helpRef.current?.focus();
  };
  const countsTitle = [
    `${EDITOR_COUNT_DEFS.ready}: ${readyCount}`,
    `${EDITOR_COUNT_DEFS.total}: ${total}`,
    `${EDITOR_COUNT_DEFS.flagged}: ${flaggedCount}`,
    `${EDITOR_COUNT_DEFS.needsRetry}: ${needsRetryCount}`,
    `${EDITOR_COUNT_DEFS.locked}: ${lockedCount}`,
    `${EDITOR_COUNT_DEFS.refined}: ${refinedCount}`,
    `តួអង្គ (Speakers): ${speakersCount}`,
    EDITOR_COUNT_OVERLAP_NOTE,
  ].join("\n");

  return (
    <div className="editor-area-statusbar">
      <span className="editor-status-left">
        {selected ? (
          <>
            ជ្រើសប្រយោគ #{selected.idx + 1} ·{" "}
            <span className="tabular-nums">
              {formatTime(selected.start, true)} –{" "}
              {formatTime(selected.end, true)}
            </span>
          </>
        ) : (
          t("editor", "noLineSelected")
        )}
      </span>
      <span className="editor-status-mid">
        {bulkGenerating ? (
          <span className="editor-status-job" role="status">
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
            <span className="tabular-nums">
              {t("editor", "bulkGenNow")} {bulkGenDone ?? 0}/
              {bulkGenTotal ?? 0}
            </span>
            {onCancelBulkGen ? (
              <button
                type="button"
                onClick={onCancelBulkGen}
                className="editor-status-job-cancel"
                aria-label={t("editor", "cancelJob")}
                title={`${t("editor", "cancelJob")} (Cancel — stops after the current line)`}
              >
                <X size={12} aria-hidden="true" />
              </button>
            ) : null}
          </span>
        ) : verifying ? (
          <span className="editor-status-job" role="status">
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
            {t("editor", "verifyingNow")}
          </span>
        ) : coverage < 1 || flagsCount > 0 ? (
          <>
            គុណភាពបកប្រែ {(coverage * 100).toFixed(1)}% · សញ្ញាបញ្ហា{" "}
            {flagsCount}{" "}
            <Link
              className="editor-status-link"
              href={`/projects/${projectId}/export`}
            >
              មើលរបាយការណ៍
            </Link>
          </>
        ) : (
          "គុណភាពបកប្រែ 100% · គ្មានសញ្ញាបញ្ហា"
        )}
      </span>
      <span className="editor-status-right">
        <span className="editor-status-counts tabular-nums" title={countsTitle}>
          {readyCount}/{total} ready · {needsRetryCount} ត្រូវយកចិត្តទុកដាក់
        </span>
        <button
          ref={helpRef}
          type="button"
          onClick={() => setShortcutsOpen((open) => !open)}
          className="editor-help-btn"
          aria-label={t("editor", "shortcuts")}
          aria-haspopup="dialog"
          aria-expanded={shortcutsOpen}
          title={SHORTCUTS_TITLE}
        >
          <CircleHelp size={13} aria-hidden="true" />
        </button>
        <EditorShortcutsSheet open={shortcutsOpen} onClose={closeShortcuts} />
      </span>
    </div>
  );
}


// ── Splitter ───────────────────────────────────────────────────────────────

export function EditorSplitter({
  axis,
  targetRef,
  cssVar,
  min,
  max,
  onCommit,
}: {
  /** "x" = drag left/right (controls a width), "y" = drag up/down (controls a height). */
  axis: "x" | "y";
  /** The shell root element whose CSS variable is updated during the drag. */
  targetRef: RefObject<HTMLElement>;
  cssVar: string;
  min: number;
  max: number;
  onCommit: (px: number) => void;
}) {
  const dragRef = useRef<{ startPos: number; startValue: number } | null>(
    null,
  );

  const readValue = (): number => {
    const el = targetRef.current;
    if (!el) return 0;
    const raw = window
      .getComputedStyle(el)
      .getPropertyValue(cssVar)
      .trim();
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) ? value : 0;
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const el = targetRef.current;
    if (!el) return;
    dragRef.current = {
      startPos: axis === "x" ? event.clientX : event.clientY,
      startValue: readValue(),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const el = targetRef.current;
    if (!drag || !el) return;
    const pos = axis === "x" ? event.clientX : event.clientY;
    // For a vertical (dock) splitter, dragging UP grows the dock.
    const delta = axis === "x" ? pos - drag.startPos : drag.startPos - pos;
    const next = Math.min(max, Math.max(min, drag.startValue + delta));
    el.style.setProperty(cssVar, `${next}px`);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer may already be released — harmless.
    }
    onCommit(Math.round(readValue()));
  };

  const handlePointerCancel = () => {
    dragRef.current = null;
  };

  return (
    <div
      role="separator"
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      className={
        axis === "x" ? "editor-splitter-v" : "editor-splitter-h"
      }
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
    />
  );
}
