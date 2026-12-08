/**
 * Editor shell layout state (Phase 2 of the editor UI rebuild).
 *
 * Small Zustand store for the resizable shell: left-column width, dock height,
 * dock collapsed — plus the playback state (Phase 4): playback speed, dub /
 * background volumes and mutes. Persisted in localStorage so the layout and
 * the playback choices survive reloads.
 *
 * Persistence is manual (not zustand/middleware/persist) so the store can be
 * read safely during SSR — `readStored` guards `window` and falls back to the
 * defaults. Values are clamped on read and on write.
 */

import { create } from "zustand";

import {
  EDITOR_GEOMETRY,
  PLAYBACK_DEFAULT_BACKGROUND_VOLUME,
  PLAYBACK_DEFAULT_DUB_VOLUME,
  PLAYBACK_RATES,
} from "@/lib/editorTokens";

const STORAGE_KEY = "khmerdub:editor-shell:v1";

/** Mobile tab below 1024px (Phase 8): which panel the tab layout shows.
 *  Persisted with the shell sizes, so the last tab is remembered. */
export type EditorMobileTab = "preview" | "lines" | "inspector" | "timeline";

export const EDITOR_SHELL_DEFAULTS = {
  leftWidth: EDITOR_GEOMETRY.leftWidthDefault, // 420
  dockHeight: EDITOR_GEOMETRY.dockHeightDefault, // 260
  dockCollapsed: false,
  playbackRate: 1,
  dubVolume: PLAYBACK_DEFAULT_DUB_VOLUME, // 1
  backgroundVolume: PLAYBACK_DEFAULT_BACKGROUND_VOLUME, // 0.12
  mutedDub: false,
  mutedBackground: false,
  mobileTab: "preview",
} as const;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Snap a stored speed to the nearest offered rate (1 when unusable). */
function snapRate(value: number): number {
  if (!Number.isFinite(value)) return 1;
  let best: number = PLAYBACK_RATES[0];
  for (const candidate of PLAYBACK_RATES) {
    if (Math.abs(candidate - value) < Math.abs(best - value)) best = candidate;
  }
  return best;
}

/** Clamp a 0–1 volume without rounding (clamp() rounds to whole pixels). */
function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

type StoredShell = {
  leftWidth?: unknown;
  dockHeight?: unknown;
  dockCollapsed?: unknown;
  mobileTab?: unknown;
  playbackRate?: unknown;
  dubVolume?: unknown;
  backgroundVolume?: unknown;
  mutedDub?: unknown;
  mutedBackground?: unknown;
};

function readStored(): Partial<{
  leftWidth: number;
  dockHeight: number;
  dockCollapsed: boolean;
  mobileTab: EditorMobileTab;
  playbackRate: number;
  dubVolume: number;
  backgroundVolume: number;
  mutedDub: boolean;
  mutedBackground: boolean;
}> {
  try {
    if (typeof window === "undefined") return {};
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredShell;
    if (!parsed || typeof parsed !== "object") return {};
    return {
      leftWidth: clamp(
        Number(parsed.leftWidth),
        EDITOR_GEOMETRY.leftWidthMin,
        EDITOR_GEOMETRY.leftWidthMax,
      ),
      dockHeight: clamp(
        Number(parsed.dockHeight),
        EDITOR_GEOMETRY.dockHeightMin,
        EDITOR_GEOMETRY.dockHeightMax,
      ),
      dockCollapsed: parsed.dockCollapsed === true,
      ...(typeof parsed.mobileTab === "string" &&
        ["preview", "lines", "inspector", "timeline"].includes(parsed.mobileTab)
        ? { mobileTab: parsed.mobileTab as EditorMobileTab }
        : {}),
      playbackRate: snapRate(Number(parsed.playbackRate)),
      ...(Number.isFinite(Number(parsed.dubVolume))
        ? { dubVolume: clamp01(Number(parsed.dubVolume)) }
        : {}),
      ...(Number.isFinite(Number(parsed.backgroundVolume))
        ? { backgroundVolume: clamp01(Number(parsed.backgroundVolume)) }
        : {}),
      ...(typeof parsed.mutedDub === "boolean" ? { mutedDub: parsed.mutedDub } : {}),
      ...(typeof parsed.mutedBackground === "boolean"
        ? { mutedBackground: parsed.mutedBackground }
        : {}),
    };
  } catch {
    return {};
  }
}

function persist(state: {
  leftWidth: number;
  dockHeight: number;
  dockCollapsed: boolean;
  playbackRate: number;
  dubVolume: number;
  backgroundVolume: number;
  mutedDub: boolean;
  mutedBackground: boolean;
  mobileTab: EditorMobileTab;
}): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        leftWidth: state.leftWidth,
        dockHeight: state.dockHeight,
        dockCollapsed: state.dockCollapsed,
        mobileTab: state.mobileTab,
        playbackRate: state.playbackRate,
        dubVolume: state.dubVolume,
        backgroundVolume: state.backgroundVolume,
        mutedDub: state.mutedDub,
        mutedBackground: state.mutedBackground,
      }),
    );
  } catch {
    // localStorage may be unavailable (private mode, quota) — layout just
    // does not persist. Never throw from a setter.
  }
}

export type EditorShellState = {
  leftWidth: number;
  dockHeight: number;
  dockCollapsed: boolean;
  /** Mobile tab below 1024px (Phase 8). Persisted; "preview" by default. */
  mobileTab: EditorMobileTab;
  /** Playback speed (Phase 4). 1 = normal. One of PLAYBACK_RATES. */
  playbackRate: number;
  /** Dub-track volume 0–1 (Phase 4). */
  dubVolume: number;
  /** Background-music volume 0–1 (Phase 4). */
  backgroundVolume: number;
  /** Dub-track mute (Phase 4, persisted; the M key and the rail/transport buttons share it). */
  mutedDub: boolean;
  /** Background-track mute (Phase 4, persisted). */
  mutedBackground: boolean;
  setLeftWidth: (px: number) => void;
  setDockHeight: (px: number) => void;
  setDockCollapsed: (collapsed: boolean) => void;
  setMobileTab: (tab: EditorMobileTab) => void;
  setPlaybackRate: (rate: number) => void;
  setDubVolume: (volume: number) => void;
  setBackgroundVolume: (volume: number) => void;
  setMutedDub: (muted: boolean) => void;
  setMutedBackground: (muted: boolean) => void;
};

export const useEditorShellStore = create<EditorShellState>((set, get) => ({
  leftWidth: EDITOR_SHELL_DEFAULTS.leftWidth,
  dockHeight: EDITOR_SHELL_DEFAULTS.dockHeight,
  dockCollapsed: EDITOR_SHELL_DEFAULTS.dockCollapsed,
  mobileTab: EDITOR_SHELL_DEFAULTS.mobileTab,
  playbackRate: EDITOR_SHELL_DEFAULTS.playbackRate,
  dubVolume: EDITOR_SHELL_DEFAULTS.dubVolume,
  backgroundVolume: EDITOR_SHELL_DEFAULTS.backgroundVolume,
  mutedDub: EDITOR_SHELL_DEFAULTS.mutedDub,
  mutedBackground: EDITOR_SHELL_DEFAULTS.mutedBackground,
  ...readStored(),
  setLeftWidth: (px) => {
    set({
      leftWidth: clamp(
        px,
        EDITOR_GEOMETRY.leftWidthMin,
        EDITOR_GEOMETRY.leftWidthMax,
      ),
    });
    persist(get());
  },
  setDockHeight: (px) => {
    set({
      dockHeight: clamp(
        px,
        EDITOR_GEOMETRY.dockHeightMin,
        EDITOR_GEOMETRY.dockHeightMax,
      ),
    });
    persist(get());
  },
  setDockCollapsed: (collapsed) => {
    set({ dockCollapsed: collapsed });
    persist(get());
  },
  setMobileTab: (tab) => {
    set({ mobileTab: tab });
    persist(get());
  },
  setPlaybackRate: (rate) => {
    set({ playbackRate: snapRate(rate) });
    persist(get());
  },
  setDubVolume: (volume) => {
    set({ dubVolume: clamp01(volume) });
    persist(get());
  },
  setBackgroundVolume: (volume) => {
    set({ backgroundVolume: clamp01(volume) });
    persist(get());
  },
  setMutedDub: (muted) => {
    set({ mutedDub: muted });
    persist(get());
  },
  setMutedBackground: (muted) => {
    set({ mutedBackground: muted });
    persist(get());
  },
}));
