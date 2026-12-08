"use client";

/**
 * Editor Phase 8 components (toasts finished, honest states, mobile tabs,
 * accessibility) of the editor UI rebuild.
 *
 * Two components that live outside the desktop grid shell:
 * - EditorShortcutsSheet — the real keyboard-shortcuts sheet behind the
 *   status-bar "?" button. Every row comes from EDITOR_SHORTCUTS below,
 *   which mirrors the page-level `keydown` handler in
 *   `app/projects/[id]/editor/page.tsx` exactly (Space, J/L, M, ArrowUp/
 *   ArrowDown, Ctrl+Enter) — no shortcut is listed that the page does not
 *   handle. The sheet closes on Escape and on overlay click, returns focus
 *   to the "?" button, and stops the listed shortcut keys reaching the
 *   page handler while it is open.
 * - EditorMobileTabs — the <1024px tab bar (Preview / Lines / Inspector /
 *   Timeline). It switches the REAL panels: the page sets
 *   `data-mobile-tab` on the shell root and the Phase 8 CSS shows exactly
 *   one panel per tab. The selected tab is the shell store's `mobileTab`
 *   (persisted in localStorage, like the shell sizes), so the last tab is
 *   remembered across reloads. The Lines tab badge is the real total from
 *   `selectEditorCounts` (segments.length), never a hardcoded number.
 *
 * Visible Khmer labels come from `lib/i18n` (section "editor"); English
 * appears only in `title` tooltips / hint text, per the Khmer-first rule.
 */

import { useEffect, useRef } from "react";
import { Clock, List, PanelRight, Video, X } from "lucide-react";

import { t } from "@/lib/i18n";
import type { EditorMobileTab } from "@/stores/useEditorShellStore";
import { cn } from "@/lib/utils";

// ── Shortcuts (single source of truth — mirrors the page keydown handler) ──

/**
 * Every shortcut the editor page actually handles. The page handler also
 * ignores keys while focus is in an INPUT / TEXTAREA / SELECT, and ignores
 * Space while focus is on a BUTTON or link — the sheet states that below
 * (key `shortcutsNote`), so the list never promises more than the handler
 * does.
 */
export type EditorPhase8Key =
  | "shortcutPlay"
  | "shortcutSeek"
  | "shortcutMute"
  | "shortcutPrevNext"
  | "shortcutRefine"
  | "mobilePreview"
  | "mobileLines"
  | "mobileInspector"
  | "mobileTimeline";

export const EDITOR_SHORTCUTS: {
  keys: string;
  labelKey: EditorPhase8Key;
  hint: string;
}[] = [
  { keys: "Space", labelKey: "shortcutPlay", hint: "Play / pause" },
  { keys: "J / L", labelKey: "shortcutSeek", hint: "Seek −10s / +10s" },
  { keys: "M", labelKey: "shortcutMute", hint: "Mute / unmute dub" },
  { keys: "↑ / ↓", labelKey: "shortcutPrevNext", hint: "Previous / next line" },
  {
    keys: "Ctrl+Enter",
    labelKey: "shortcutRefine",
    hint: "Refine selected line",
  },
];

// Keys the page handler acts on — stopped at the sheet so opening the
// sheet never seeks, mutes or refines the project behind it.
const SHEET_HANDLED_KEYS = [" ", "j", "J", "l", "L", "m", "M", "ArrowUp", "ArrowDown"];

export function EditorShortcutsSheet({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
  }, [open ]);

  if (!open) return null;

  const handlePanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    // Ctrl+Enter is a page shortcut too — stop it (and the plain keys)
    // reaching the window keydown handler while the sheet is open.
    if (
      ((event.metaKey || event.ctrlKey) && event.key === "Enter") ||
      SHEET_HANDLED_KEYS.includes(event.key)
    ) {
      event.stopPropagation();
    }
  };

  return (
    <div
      className="editor-shortcuts-overlay"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="editor-shortcuts-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={t("editor", "shortcuts")}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={handlePanelKeyDown}
      >
        <div className="editor-shortcuts-head">
          <span className="editor-shortcuts-title">
            {t("editor", "shortcuts")}
          </span>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="editor-shortcuts-close"
            aria-label={t("editor", "shortcutsClose")}
            title={`${t("editor", "shortcutsClose")} (Close — Esc)`}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
        <ul className="editor-shortcuts-list">
          {EDITOR_SHORTCUTS.map((row) => (
            <li key={row.keys} className="editor-shortcuts-row">
              <kbd className="editor-shortcuts-keys">{row.keys}</kbd>
              <span className="editor-shortcuts-label">
                {t("editor", row.labelKey)}
              </span>
              <span className="editor-shortcuts-hint">{row.hint}</span>
            </li>
          ))}
        </ul>
        <p className="editor-shortcuts-note">{t("editor", "shortcutsNote")}</p>
      </div>
    </div>
  );
}

// ── Mobile tabs (<1024px) ───────────────────────────────────────────────────

const MOBILE_TABS: {
  id: EditorMobileTab;
  icon: React.ReactNode;
  labelKey: EditorPhase8Key;
  hint: string;
}[] = [
  { id: "preview", icon: <Video size={15} />, labelKey: "mobilePreview", hint: "Preview" },
  { id: "lines", icon: <List size={15} />, labelKey: "mobileLines", hint: "Lines" },
  { id: "inspector", icon: <PanelRight size={15} />, labelKey: "mobileInspector", hint: "Inspector" },
  { id: "timeline", icon: <Clock size={15} />, labelKey: "mobileTimeline", hint: "Timeline" },
];

export function EditorMobileTabs({
  value,
  onChange,
  total,
}: {
  value: EditorMobileTab;
  onChange: (tab: EditorMobileTab) => void;
  /** Real line total (segments.length via selectEditorCounts) for the Lines badge. */
  total: number;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);

  const focusTab = (tab: EditorMobileTab) => {
    listRef.current
      ?.querySelector<HTMLButtonElement>(`[data-mobile-tab-btn="${tab}"]`)
      ?.focus();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const index = MOBILE_TABS.findIndex((tab) => tab.id === value);
    let next: number | null = null;
    if (event.key === "ArrowRight") next = (index + 1) % MOBILE_TABS.length;
    else if (event.key === "ArrowLeft")
      next = (index - 1 + MOBILE_TABS.length) % MOBILE_TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = MOBILE_TABS.length - 1;
    if (next === null) return;
    event.preventDefault();
    const tab = MOBILE_TABS[next].id;
    onChange(tab);
    focusTab(tab);
  };

  return (
    <div
      ref={listRef}
      className="editor-mobile-tabs"
      role="tablist"
      aria-label={t("editor", "mobileTabs")}
      onKeyDown={handleKeyDown}
    >
      {MOBILE_TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          data-mobile-tab-btn={tab.id}
          aria-selected={value === tab.id}
          tabIndex={value === tab.id ? 0 : -1}
          onClick={() => onChange(tab.id)}
          className={cn(
            "editor-mobile-tab",
            value === tab.id && "editor-mobile-tab-active",
          )}
          title={`${t("editor", tab.labelKey)} (${tab.hint})`}
        >
          <span aria-hidden="true">{tab.icon}</span>
          <span className="font-khmer">{t("editor", tab.labelKey)}</span>
          {tab.id === "lines" && total > 0 ? (
            <span className="editor-mobile-tab-badge tabular-nums">
              {total}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}
