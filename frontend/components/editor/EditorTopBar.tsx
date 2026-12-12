"use client";

/**
 * Editor top-bar menus (Phase 3 of the editor UI rebuild, v3 step 3).
 *
 * Interactive menus that live in the 48px top bar. They render the
 * EXISTING editor behaviour — no handler, API or data-model changes here.
 * The page (`app/projects/[id]/editor/page.tsx`) wires them to the existing
 * state and handlers.
 *
 * - EditorPipelinePopover — the ONE pipeline chip (centre of the top bar)
 *   with a real popover. It shows real data only: the engines the editor
 *   already displays (see ENGINE_LABELS below), the project's source
 *   language, the dub language (Khmer), and the counts breakdown from
 *   `selectEditorCounts` (lib/editorCounts.ts), each count with its
 *   definition and the overlap rule.
 * - EditorFileMenu — a real File menu. Every item maps to a real existing
 *   action or route: New project -> `/` (the home page is where a project
 *   is created, via UploadDropzone + `api.createProject`); Import ->
 *   `/projects` (the old Import Folder link's destination); Save -> the
 *   existing autosave flush path (`flushPendingEdits` + design save, the
 *   same save `openExport` runs before routing); Settings -> `/settings`.
 *   No action is invented.
 * - EditorAiMenu (v3 step 3) — Verify + Refine all, the SAME handlers the
 *   dock tools rail uses (runVerify / open the refine-all modal). The
 *   tools-rail duplicates are removed in step 7.
 *
 * All panels use `position: fixed` anchored to their trigger. The top
 * bar has `overflow: hidden`, so an absolutely-positioned panel inside it
 * would be clipped; a fixed panel escapes that (no transformed ancestor
 * sits between it and the viewport). A panel is compact (max-height
 * 60vh, internally scrollable), closes on outside click and on Escape,
 * and never covers the whole workspace — it is a small anchored panel,
 * not a modal. `useAnchoredPanel` + `PANEL_CLASS` are exported for the
 * app rail's engine popover (EditorAppRail).
 *
 * Visible Khmer labels come from `lib/i18n` (section "editor"); English
 * appears only in `title` tooltips, per the Khmer-first rule.
 */

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  ChevronDown,
  FolderInput,
  FolderOpen,
  Languages,
  Loader2,
  Mic,
  Plus,
  Save,
  Settings,
  ShieldCheck,
  Sparkles,
  Volume2,
  Wand2,
  X,
} from "lucide-react";

import {
  EDITOR_COUNT_DEFS,
  EDITOR_COUNT_OVERLAP_NOTE,
  type EditorCountKey,
  type EditorCounts,
} from "@/lib/editorCounts";
import { t } from "@/lib/i18n";

// ── Fixed engine labels ────────────────────────────────────────────────────
// The snapshot payload has NO per-project engine fields (Project carries
// only `language`; provider settings live in Settings, which the editor
// page does not load), so these are the fixed engine labels the editor
// itself already displays: the Phase 2 Pipeline chip showed
// "faster-whisper · Gemini" and the action bar shows "Edge TTS". They are
// labels of the app's configured engines, not a per-project picker —
// CamDub has no in-editor provider picker. Source language, dub language
// and every count below ARE live per-project data.
const ENGINE_LABELS = {
  stt: "faster-whisper",
  translate: "Gemini",
  tts: "Edge TTS",
} as const;

// ── Shared anchored-panel behaviour ────────────────────────────────────────
// One hook for every top-bar/rail menu: open/close, fixed position
// anchored to the trigger (clamped inside the viewport), close on
// outside click and on Escape, reposition on window resize.
// Placements: below-start (File menu), below-end (AI menu, right side),
// above-start (engine popover at the bottom of the app rail).

export function useAnchoredPanel(
  panelWidth: number,
  placement: "below-start" | "below-end" | "above-start" = "below-start",
) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<CSSProperties>({});

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const anchorLeft =
      placement === "below-end" ? rect.right - panelWidth : rect.left;
    const left = Math.max(
      8,
      Math.min(anchorLeft, window.innerWidth - panelWidth - 8),
    );
    setStyle({
      ...(placement === "above-start"
        ? { bottom: window.innerHeight - rect.top + 6 }
        : { top: rect.bottom + 6 }),
      left,
      width: panelWidth,
      maxHeight: "min(60vh, 460px)",
    });
  }, [panelWidth, placement]);

  const close = useCallback(() => setOpen(false), []);

  const toggle = useCallback(() => {
    setOpen((wasOpen) => {
      if (!wasOpen) {
        // Measure after this render commits (the trigger never moves while
        // closed, so measuring on the next frame is exact).
        requestAnimationFrame(updatePosition);
      }
      return !wasOpen;
    });
  }, [updatePosition]);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !panelRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onResize = () => updatePosition();
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
  }, [open, updatePosition]);

  return { open, toggle, close, triggerRef, panelRef, style };
}

export const PANEL_CLASS =
  "fixed z-[9000] overflow-y-auto rounded-[10px] border border-[var(--editor-border)] bg-[var(--editor-panel)] text-[var(--editor-text)] shadow-[var(--editor-shadow-menu)]";

// ── Pipeline popover ───────────────────────────────────────────────────────

const COUNT_ROWS: {
  key: EditorCountKey;
  labelKey:
    | "countTotal"
    | "countReady"
    | "countMissing"
    | "countFailed"
    | "countFlagged"
    | "countNeedsRetry"
    | "countLocked"
    | "countRefined";
}[] = [
  { key: "total", labelKey: "countTotal" },
  { key: "ready", labelKey: "countReady" },
  { key: "missing", labelKey: "countMissing" },
  { key: "failed", labelKey: "countFailed" },
  { key: "flagged", labelKey: "countFlagged" },
  { key: "needsRetry", labelKey: "countNeedsRetry" },
  { key: "locked", labelKey: "countLocked" },
  { key: "refined", labelKey: "countRefined" },
];

export function EditorPipelinePopover({
  counts,
  sourceLangLabel,
}: {
  counts: EditorCounts;
  sourceLangLabel: string;
}) {
  const { open, toggle, close, triggerRef, panelRef, style } =
    useAnchoredPanel(340);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t("editor", "pipelineTitle")}
        title={`${t("editor", "pipelineTitle")} (Pipeline — click for engines, languages and line counts)`}
        className="chip hidden shrink-0 cursor-pointer hover:border-white/25 md:inline-flex"
      >
        <Mic size={11} aria-hidden="true" /> faster-whisper · Gemini ·{" "}
        {sourceLangLabel} → ខ្មែរ
        <ChevronDown
          size={11}
          aria-hidden="true"
          className={open ? "rotate-180 transition-transform" : "transition-transform"}
        />
      </button>
      {open ? (
        <div
          ref={panelRef}
          role="dialog"
          aria-label={t("editor", "pipelineTitle")}
          className={PANEL_CLASS}
          style={style}
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--editor-border)] px-3 py-2.5">
            <span className="font-khmer text-sm font-semibold">
              {t("editor", "pipelineTitle")}
            </span>
            <button
              type="button"
              onClick={close}
              aria-label={t("editor", "pipelineClose")}
              title={`${t("editor", "pipelineClose")} (Close — Esc)`}
              className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-white/60 transition hover:bg-white/[0.06] hover:text-white"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>

          <div className="px-3 py-2">
            <p className="pb-1 pt-1 text-[12px] font-semibold uppercase tracking-wide text-white/40">
              {t("editor", "pipelineEngines")}
            </p>
            <dl className="divide-y divide-white/[0.06]">
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="flex items-center gap-2 font-khmer text-[13px] text-white/80">
                  <Mic size={13} className="shrink-0 text-[var(--editor-primary)]" aria-hidden="true" />
                  {t("editor", "pipelineStt")}
                </dt>
                <dd className="text-[13px] tabular-nums text-white/90">
                  {ENGINE_LABELS.stt}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="flex items-center gap-2 font-khmer text-[13px] text-white/80">
                  <Languages size={13} className="shrink-0 text-[var(--editor-primary)]" aria-hidden="true" />
                  {t("editor", "pipelineTranslate")}
                </dt>
                <dd className="text-[13px] tabular-nums text-white/90">
                  {ENGINE_LABELS.translate}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="flex items-center gap-2 font-khmer text-[13px] text-white/80">
                  <Volume2 size={13} className="shrink-0 text-[var(--editor-primary)]" aria-hidden="true" />
                  {t("editor", "pipelineTts")}
                </dt>
                <dd className="text-[13px] tabular-nums text-white/90">
                  {ENGINE_LABELS.tts}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="font-khmer text-[13px] text-white/80">
                  {t("editor", "pipelineSource")}
                </dt>
                <dd className="font-khmer text-[13px] text-white/90">
                  {sourceLangLabel}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="font-khmer text-[13px] text-white/80">
                  {t("editor", "pipelineDub")}
                </dt>
                <dd className="font-khmer text-[13px] text-white/90">ខ្មែរ</dd>
              </div>
            </dl>
          </div>

          <div className="border-t border-[var(--editor-border)] px-3 py-2">
            <p className="pb-1 pt-1 text-[12px] font-semibold uppercase tracking-wide text-white/40">
              {t("editor", "pipelineCounts")}
            </p>
            <dl className="divide-y divide-white/[0.06]">
              {COUNT_ROWS.map(({ key, labelKey }) => (
                <div
                  key={key}
                  className="flex items-center justify-between gap-3 py-1.5"
                  title={EDITOR_COUNT_DEFS[key]}
                >
                  <dt className="font-khmer text-[13px] leading-[1.6] text-white/80">
                    {t("editor", labelKey)}
                  </dt>
                  <dd className="text-[13px] tabular-nums text-white/90">
                    {counts[key]}
                  </dd>
                </div>
              ))}
            </dl>
            <p
              className="border-t border-white/[0.06] pt-2 font-khmer text-[12px] leading-[1.6] text-white/50"
              title={EDITOR_COUNT_OVERLAP_NOTE}
            >
              {EDITOR_COUNT_OVERLAP_NOTE}
            </p>
          </div>
        </div>
      ) : null}
    </>
  );
}

// ── File menu ──────────────────────────────────────────────────────────────

function FileMenuLink({
  href,
  icon,
  label,
  hint,
  onNavigate,
}: {
  href: string;
  icon: React.ReactNode;
  label: string;
  hint: string;
  onNavigate: () => void;
}) {
  return (
    <Link
      href={href}
      role="menuitem"
      onClick={onNavigate}
      title={hint}
      className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 font-khmer text-[13px] leading-[1.6] text-white/85 transition hover:bg-white/[0.06] hover:text-white"
    >
      <span className="shrink-0 text-white/60" aria-hidden="true">
        {icon}
      </span>
      {label}
    </Link>
  );
}

export function EditorFileMenu({
  onSave,
  saveBusy,
}: {
  /** Flush pending edits + save the caption design now (the autosave path). */
  onSave: () => void;
  /** True while an autosave is already in flight. */
  saveBusy: boolean;
}) {
  const { open, toggle, close, triggerRef, panelRef, style } =
    useAnchoredPanel(264);

  // Phase 8 — keyboard navigation: Down / Up move between menu items,
  // Home / End jump to the first / last item. (Escape + outside click
  // already close the menu via useAnchoredPanel.)
  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(
      panelRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ??
        [],
    );
    if (items.length === 0) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next = 0;
    if (event.key === "ArrowDown") next = (index + 1) % items.length;
    else if (event.key === "ArrowUp")
      next = (index - 1 + items.length) % items.length;
    else if (event.key === "End") next = items.length - 1;
    items[next]?.focus();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("editor", "fileMenu")}
        title={`${t("editor", "fileMenu")} (File menu)`}
        className="btn btn-ghost btn-sm shrink-0"
      >
        <FolderOpen size={13} aria-hidden="true" />
        <span className="font-khmer">{t("editor", "fileMenu")}</span>
        <ChevronDown
          size={12}
          aria-hidden="true"
          className={open ? "rotate-180 transition-transform" : "transition-transform"}
        />
      </button>
      {open ? (
        <div
          ref={panelRef}
          role="menu"
          aria-label={t("editor", "fileMenu")}
          className={PANEL_CLASS}
          style={style}
          onKeyDown={handleMenuKeyDown}
        >
          <div className="p-1.5">
            <FileMenuLink
              href="/"
              icon={<Plus size={14} aria-hidden="true" />}
              label={t("editor", "fileNew")}
              hint="New project — the home page creates a project from a video (UploadDropzone + api.createProject)"
              onNavigate={close}
            />
            <FileMenuLink
              href="/projects"
              icon={<FolderInput size={14} aria-hidden="true" />}
              label={t("editor", "fileImport")}
              hint="Import folder — open the project list, where video import lives"
              onNavigate={close}
            />
            <div
              className="mx-2 my-1 h-px bg-white/10"
              role="separator"
              aria-hidden="true"
            />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                close();
                onSave();
              }}
              disabled={saveBusy}
              title={
                saveBusy
                  ? "កំពុងរក្សាទុកស្វ័យប្រវត្តិ… (Autosave already running)"
                  : "រក្សាទុកការកែប្រែទាំងអស់ឥឡូវនេះ (Save now — flush pending edits)"
              }
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left font-khmer text-[13px] leading-[1.6] text-white/85 transition hover:bg-white/[0.06] hover:text-white disabled:opacity-40"
            >
              <span className="shrink-0 text-white/60" aria-hidden="true">
                {saveBusy ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Save size={14} aria-hidden="true" />
                )}
              </span>
              {t("editor", "fileSave")}
            </button>
            <div
              className="mx-2 my-1 h-px bg-white/10"
              role="separator"
              aria-hidden="true"
            />
            <FileMenuLink
              href="/settings"
              icon={<Settings size={14} aria-hidden="true" />}
              label={t("editor", "fileSettings")}
              hint="Settings — AI providers, models and keys"
              onNavigate={close}
            />
          </div>
        </div>
      ) : null}
    </>
  );
}

// ── AI menu (v3 step 3) ────────────────────────────────────────────────────

/**
 * Top-bar AI menu: Verify + Refine all. Both call the SAME handlers the
 * dock tools rail uses (runVerify / open the refine-all modal in the
 * page). The tools-rail duplicates are removed in step 7, leaving this
 * as the one place.
 */
export function EditorAiMenu({
  onVerify,
  verifying,
  onRefineAll,
}: {
  /** Run Verify (the same runVerify the tools rail and Recap use). */
  onVerify: () => void;
  /** True while Verify is running. */
  verifying: boolean;
  /** Open the refine-all modal (the same one the tools rail opens). */
  onRefineAll: () => void;
}) {
  const { open, toggle, close, triggerRef, panelRef, style } =
    useAnchoredPanel(264, "below-end");

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(
      panelRef.current?.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not([disabled])',
      ) ?? [],
    );
    if (items.length === 0) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next = 0;
    if (event.key === "ArrowDown") next = (index + 1) % items.length;
    else if (event.key === "ArrowUp")
      next = (index - 1 + items.length) % items.length;
    else if (event.key === "End") next = items.length - 1;
    items[next]?.focus();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("editor", "aiMenu")}
        title={`${t("editor", "aiMenu")} (AI — Verify and Refine all)`}
        className="btn btn-soft btn-sm shrink-0"
      >
        <Sparkles size={13} aria-hidden="true" />
        <span>{t("editor", "aiMenu")}</span>
        <ChevronDown
          size={12}
          aria-hidden="true"
          className={open ? "rotate-180 transition-transform" : "transition-transform"}
        />
      </button>
      {open ? (
        <div
          ref={panelRef}
          role="menu"
          aria-label={t("editor", "aiMenu")}
          className={PANEL_CLASS}
          style={style}
          onKeyDown={handleMenuKeyDown}
        >
          <div className="p-1.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                close();
                onVerify();
              }}
              disabled={verifying}
              title={
                verifying
                  ? `${t("editor", "verifyingNow")} (Verify is running)`
                  : `${t("editor", "aiVerify")} (Verify — check every line's translation)`
              }
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left font-khmer text-[13px] leading-[1.6] text-white/85 transition hover:bg-white/[0.06] hover:text-white disabled:opacity-40"
            >
              <span className="shrink-0 text-white/60" aria-hidden="true">
                {verifying ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <ShieldCheck size={14} aria-hidden="true" />
                )}
              </span>
              {verifying ? t("editor", "verifyingNow") : t("editor", "aiVerify")}
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                close();
                onRefineAll();
              }}
              title={`${t("editor", "aiRefineAll")} (Refine all — choose a style, locked lines are skipped)`}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left font-khmer text-[13px] leading-[1.6] text-white/85 transition hover:bg-white/[0.06] hover:text-white"
            >
              <span className="shrink-0 text-white/60" aria-hidden="true">
                <Wand2 size={14} aria-hidden="true" />
              </span>
              {t("editor", "aiRefineAll")}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
