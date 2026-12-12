/**
 * CamDub editor brand tokens (Phase 1 of the editor UI rebuild,
 * aligned to the v3 spec 2026-12-11).
 *
 * Single source of truth for the editor's visual identity. Values are mirrored
 * as CSS variables in `styles/editor-tokens.css` under `.editor-shell` — keep
 * the two in sync. The CSS variables are what components actually use; this
 * module is for TypeScript consumers (speaker colours, count definitions) and
 * for documentation.
 *
 * Rules from the spec:
 * - Khmer-first labels (English only in tooltips).
 * - No backdrop-filter / blur / heavy shadows on rows (shadows only on
 *   floating menus).
 * - Motion 120–160ms; `prefers-reduced-motion` is respected by the global
 *   rule in `app/globals.css`.
 */

// ── Brand colours ──────────────────────────────────────────────────────────

export const EDITOR_TOKENS = {
  ink: "#0A0E1A",
  panel: "#0F1626",
  raised: "#141C30",
  surface3: "#1B2540",
  border: "#26314D",
  text: "#F4F7FB",
  textSecondary: "#AAB4CC",
  textMuted: "#7C88A6",
  primary: "#19E3C1", // teal
  amber: "#FFB547",
  danger: "#FF5A5F",
  success: "#3DDC97",
} as const;

/** Text colour to put on a filled primary (teal) surface — AA on #19E3C1. */
export const EDITOR_PRIMARY_INK = "#04241C";

/**
 * 8-colour speaker palette. Every colour is bright enough for AA contrast
 * against the dark panel (#121A2E) when used as text or a chip, and distinct
 * enough to tell speakers apart at a glance.
 */
export const SPEAKER_PALETTE = [
  "#5AA9FF", // 0 blue
  "#FF7EB6", // 1 pink
  "#FFB547", // 2 amber
  "#A78BFA", // 3 violet
  "#34D399", // 4 green
  "#FF8A5C", // 5 orange
  "#22D3EE", // 6 cyan
  "#E5E56B", // 7 yellow
] as const;

export function speakerColor(index: number): string {
  const i = Number.isFinite(index) ? Math.abs(Math.floor(index)) : 0;
  return SPEAKER_PALETTE[i % SPEAKER_PALETTE.length];
}

// ── Geometry ───────────────────────────────────────────────────────────────

export const EDITOR_GEOMETRY = {
  radiusPanel: 10,
  radiusControl: 8,
  spacingGrid: 8,
  controlHeight: 32,
  controlHeightLarge: 40,
  chipHeight: 24,
  topBarHeight: 48,
  actionBarHeight: 44,
  statusBarHeight: 28,
  dockHeightDefault: 260,
  dockHeightMin: 120,
  dockHeightMax: 480,
  leftWidthDefault: 420, // SSR fallback only — the store defaults to 32% of the viewport on first load
  leftWidthMin: 360,
  /** Safety net for the store clamp; the page enforces max 42% of the viewport. */
  leftWidthMax: 900,
  toolsRailWidth: 64,
  appRailWidth: 56,
  appRailWidthExpanded: 220,
  inspectorWidth: 320,
} as const;

// ── Playback (Phase 4) ───────────────────────────────────────────────────

/** Playback speeds offered in the transport bar. 1x is the default. */
export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
/** Default dub / background volumes (0–1). Background ships quiet (0.12),
 *  matching what VideoStage used internally before Phase 4 lifted it. */
export const PLAYBACK_DEFAULT_DUB_VOLUME = 1;
export const PLAYBACK_DEFAULT_BACKGROUND_VOLUME = 0.12;

// ── Typography ─────────────────────────────────────────────────────────────

/**
 * Font stacks. The fonts themselves are loaded in `app/layout.tsx`
 * (Kantumruy Pro, Poppins, Battambang, Noto Sans Khmer) — these stacks only
 * choose the order.
 */
export const EDITOR_FONTS = {
  /** UI text: English/numbers in Poppins, Khmer falls back to Kantumruy Pro. */
  sans: '"Poppins", "Kantumruy Pro", "Noto Sans Khmer", system-ui, sans-serif',
  /** Khmer text: Kantumruy Pro first, Battambang as the accepted fallback. */
  khmer: '"Kantumruy Pro", "Battambang", "Noto Sans Khmer", sans-serif',
} as const;

export const EDITOR_TYPE = {
  body: 14,
  khmerLine: 17,
  secondary: 13,
  min: 12,
  /** Khmer line-height, never below 1.65. */
  khmerLineHeight: 1.65,
} as const;

// ── Motion ─────────────────────────────────────────────────────────────────

export const EDITOR_MOTION = {
  /** 120–160ms for hover / open / close. */
  durationMs: 140,
  ease: "cubic-bezier(0.22, 1, 0.36, 1)",
} as const;

/** Shadow used ONLY on floating menus (dropdowns, the notification log). Never on rows. */
export const EDITOR_SHADOW_MENU = "0 16px 48px -12px rgba(0, 0, 0, 0.8)";
