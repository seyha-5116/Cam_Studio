"use client";

/**
 * Editor lines panel (Phase 5 of the editor UI rebuild).
 *
 * The center panel holds the toolbar and the SegmentList table — this file
 * is the toolbar + bulk bar. These two presentational components render the
 * EXISTING editor behaviour — no handler, API or data-model changes here.
 * The page (`app/projects/[id]/editor/page.tsx`) wires them to the
 * existing state and handlers.
 *
 * - EditorLinesToolbar — the search (Chinese/Khmer, live), speaker filter,
 *   issues-only toggle and Inspector toggle, exactly as the old toolbar
 *   row had them. Two changes, both deliberate:
 *   1. The filtered/total count moved OUT of this row into the panel
 *      header (PanelHeader, in the page) so the same number is not shown
 *      twice in adjacent rows. The value is unchanged:
 *      `filteredSegments.length / counts.total` — a filter result, not a
 *      P2 count (see AUDIT.md §3.4).
 *   2. The issues-only control is now a real two-way toggle. Before, the
 *      toolbar only showed a "show all" button while issues-only was on;
 *      there was no way to turn it ON from the toolbar. It now drives the
 *      same `router.replace(...?issues=1)` the action-bar Fix Lines button
 *      uses, so the two stay in sync (both read `issuesOnly` from the URL
 *      search param). Its badge is `counts.flagged` from the P2 selector.
 * - EditorBulkBar — appears above the list while one or more lines are
 *   bulk-checked. Every action maps to a REAL existing per-segment
 *   handler, run one line at a time by the page (the backend has no bulk
 *   endpoint): Refine (`refineSegment`), regenerate TTS (`regenerateTts`)
 *   and lock toggle (`persistSegment({ locked })`). Locked lines are
 *   skipped by Refine / regenerate, exactly like the per-row buttons.
 *   Refine All and Verify are NOT here — they live in the tools rail
 *   (one primary place per action). There is deliberately no bulk speaker
 *   change, no bulk delete and no bulk split: no such API exists.
 *
 * Visible Khmer labels come from `lib/i18n` (section "editor"); English
 * appears only in `title` tooltips, per the Khmer-first rule.
 */

import {
  Lock,
  PanelRight,
  RefreshCw,
  Search,
  Sparkles,
  Wrench,
  X,
} from "lucide-react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Speaker } from "@/lib/types";

// ── Lines toolbar ──────────────────────────────────────────────────────────

export function EditorLinesToolbar({
  query,
  onQueryChange,
  speakerFilter,
  onSpeakerFilterChange,
  speakers,
  issuesOnly,
  flaggedCount,
  onToggleIssuesOnly,
  inspectorOpen,
  onToggleInspector,
}: {
  /** Live search term (Chinese/Khmer) — the store's `query`. */
  query: string;
  onQueryChange: (value: string) => void;
  /** Speaker id, or "all". */
  speakerFilter: string;
  onSpeakerFilterChange: (value: string) => void;
  speakers: Speaker[];
  /** From the URL search param (`?issues=1`) — the same state the
   *  action-bar Fix Lines button reads. */
  issuesOnly: boolean;
  /** P2 `counts.flagged` — lines with >= 1 blocking flag. */
  flaggedCount: number;
  /** Same `router.replace` the action-bar Fix Lines button uses. */
  onToggleIssuesOnly: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
}) {
  return (
    <div className="editor-lines-toolbar">
      <div className="relative min-w-[160px] flex-1">
        <Search
          size={13}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/60"
        />
        <input
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={t("editor", "searchPlaceholder")}
          aria-label={t("editor", "searchLabel")}
          className="input py-2 pl-8 text-xs"
        />
      </div>
      <select
        value={speakerFilter}
        onChange={(event) => onSpeakerFilterChange(event.target.value)}
        aria-label={t("editor", "speakerFilterLabel")}
        className="select w-[160px] py-2 text-xs"
      >
        <option value="all">{t("editor", "speakerAll")}</option>
        {speakers.map((speaker) => (
          <option key={speaker.id} value={speaker.id}>
            {speaker.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={onToggleIssuesOnly}
        aria-pressed={issuesOnly}
        className={cn("btn btn-sm shrink-0", issuesOnly ? "btn-soft" : "btn-ghost")}
        title={
          issuesOnly
            ? `${t("editor", "issuesFilterOff")} (Show all)`
            : `${t("editor", "issuesFilterOn")} (Show only flagged lines)`
        }
      >
        <Wrench size={13} />
        <span className="font-khmer">
          {issuesOnly
            ? t("editor", "showAll")
            : `${t("editor", "fixLines")} · ${flaggedCount}`}
        </span>
      </button>
      <button
        type="button"
        onClick={onToggleInspector}
        aria-pressed={inspectorOpen}
        className={cn("btn btn-sm shrink-0", inspectorOpen ? "btn-soft" : "btn-ghost")}
        title={`${t("editor", "inspectorToggleTitle")} (Inspector)`}
      >
        <PanelRight size={13} />
        <span className="font-khmer">{t("editor", "inspectorToggle")}</span>
      </button>
      <span className="editor-lines-hint ml-auto hidden text-[11px] text-white/40 xl:inline">
        {t("editor", "toolbarHint")}
      </span>
    </div>
  );
}

// ── Bulk bar ───────────────────────────────────────────────────────────────

export function EditorBulkBar({
  selectedCount,
  lockedCount,
  busy,
  onRefine,
  onRegen,
  onToggleLock,
  onClear,
}: {
  /** How many lines are bulk-checked. */
  selectedCount: number;
  /** Of those, how many are locked (skipped by Refine / regenerate). */
  lockedCount: number;
  /** True while a bulk action is running — all buttons disable. */
  busy: boolean;
  /** Refine each selected (unlocked) line, one at a time. */
  onRefine: () => void;
  /** Regenerate TTS for each selected (unlocked) line, one at a time. */
  onRegen: () => void;
  /** Flip the lock on each selected line. */
  onToggleLock: () => void;
  /** Clear the bulk selection. */
  onClear: () => void;
}) {
  return (
    <div
      className="editor-bulk-bar"
      role="region"
      aria-label={t("editor", "bulkBarLabel")}
    >
      <span className="editor-bulk-count tabular-nums">
        {t("editor", "bulkSelected")} {selectedCount} {t("editor", "bulkLinesUnit")}
      </span>
      {lockedCount > 0 && (
        <span className="editor-bulk-note font-khmer">
          · {lockedCount} {t("editor", "bulkLockedNoteSuffix")}
        </span>
      )}
      <span className="editor-bulk-actions">
        <button
          type="button"
          onClick={onRefine}
          disabled={busy}
          className="btn btn-soft btn-sm disabled:opacity-40"
          title={`${t("editor", "bulkRefineTitle")} (Refine selected)`}
        >
          <Sparkles size={13} />
          <span className="font-khmer">{t("editor", "bulkRefine")}</span>
        </button>
        <button
          type="button"
          onClick={onRegen}
          disabled={busy}
          className="btn btn-soft btn-sm disabled:opacity-40"
          title={`${t("editor", "bulkRegenTitle")} (Regenerate voice for selected)`}
        >
          <RefreshCw size={13} />
          <span className="font-khmer">{t("editor", "generateVoice")}</span>
        </button>
        <button
          type="button"
          onClick={onToggleLock}
          disabled={busy}
          className="btn btn-soft btn-sm disabled:opacity-40"
          title={`${t("editor", "bulkLockTitle")} (Lock / unlock selected)`}
        >
          <Lock size={13} />
          <span className="font-khmer">{t("editor", "bulkLockToggle")}</span>
        </button>
        <button
          type="button"
          onClick={onClear}
          disabled={busy}
          className="btn btn-ghost btn-sm disabled:opacity-40"
          aria-label={t("editor", "bulkClear")}
          title={`${t("editor", "bulkClearTitle")} (Clear selection)`}
        >
          <X size={13} />
          <span className="font-khmer">{t("editor", "bulkClear")}</span>
        </button>
      </span>
    </div>
  );
}
