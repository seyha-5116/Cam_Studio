"use client";

/**
 * Editor app rail (v3 step 3).
 *
 * Replaces the global AppShell sidebar INSIDE the editor route only
 * (AppShell is bypassed for /editor — see components/AppShell.tsx; every
 * other page keeps the global sidebar/topbar).
 *
 * The rail is 56px wide; the inner panel expands to 220px as an overlay
 * on hover, on keyboard focus, or when pinned (pin state persists in
 * useEditorShellStore). Expanding never reflows the workspace.
 *
 * Items: logo mark (flat teal, version in the tooltip), "+" new project,
 * Home, Projects, Settings — the same real routes the global sidebar
 * links to. At the bottom, ONE engine-status dot opens a popover with
 * the real health data (Whisper / FFmpeg / AI online-offline, blockers,
 * recheck, settings link). Health is polled every 12s, the same cadence
 * AppShell used.
 *
 * Visible Khmer labels come from `lib/i18n` (section "editor"); English
 * appears only in `title` tooltips, per the Khmer-first rule.
 */

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AudioLines,
  FolderOpen,
  Home,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Settings,
  X,
} from "lucide-react";

import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import type { Health } from "@/lib/types";
import { useEditorShellStore } from "@/stores/useEditorShellStore";
import { PANEL_CLASS, useAnchoredPanel } from "./EditorTopBar";

type EngineStatus = "online" | "warning" | "offline" | "unknown";

function engineStatus(health: Health | null, loaded: boolean): EngineStatus {
  if (!loaded) return "unknown";
  if (!health) return "offline";
  if (health.faster_whisper && health.ffmpeg && health.llm_live) {
    return "online";
  }
  return "warning";
}

function RailLink({
  href,
  icon,
  label,
  hint,
  active,
}: {
  href: string;
  icon: React.ReactNode;
  label: string;
  hint: string;
  active?: boolean;
}) {
  return (
    <Link
      href={href}
      className="editor-rail-item"
      data-active={active ? "true" : undefined}
      aria-label={label}
      aria-current={active ? "page" : undefined}
      title={`${label} (${hint})`}
    >
      {icon}
      <span className="editor-rail-label font-khmer">{label}</span>
    </Link>
  );
}

export function EditorAppRail() {
  const railPinned = useEditorShellStore((state) => state.railPinned);
  const setRailPinned = useEditorShellStore((state) => state.setRailPinned);
  const [hovered, setHovered] = useState(false);
  const expanded = railPinned || hovered;

  const [health, setHealth] = useState<Health | null>(null);
  const [healthLoaded, setHealthLoaded] = useState(false);
  const mountedRef = useRef(true);

  const loadHealth = useCallback(async () => {
    try {
      const next = await api.health();
      if (!mountedRef.current) return;
      setHealth(next);
    } catch {
      if (!mountedRef.current) return;
      setHealth(null);
    } finally {
      if (mountedRef.current) setHealthLoaded(true);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadHealth();
    const timer = window.setInterval(() => void loadHealth(), 12000);
    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
    };
  }, [loadHealth]);

  const status = engineStatus(health, healthLoaded);
  const { open, toggle, close, triggerRef, panelRef, style } =
    useAnchoredPanel(300, "above-start");

  const blockers = [
    ...(health?.start_blockers ?? []),
    ...(health?.required_failures ?? []),
  ].slice(0, 3);
  const llmFix = health?.llm_blocker?.fix_km;

  const rows: { label: string; online: boolean }[] = [
    { label: t("editor", "engineWhisper"), online: Boolean(health?.faster_whisper) },
    { label: t("editor", "engineFfmpeg"), online: Boolean(health?.ffmpeg) },
    { label: t("editor", "engineAi"), online: Boolean(health?.llm_live) },
  ];

  return (
    <nav className="editor-app-rail" aria-label="CamDub Studio">
      <div
        className="editor-app-rail-panel"
        data-expanded={expanded ? "true" : "false"}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setHovered(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) {
            setHovered(false);
          }
        }}
      >
        <div className="editor-rail-mark" title="CamDub Studio — v3.0">
          <span className="editor-rail-mark-icon" aria-hidden="true">
            <AudioLines size={18} />
          </span>
          <span className="editor-rail-mark-name">CamDub Studio</span>
        </div>

        <RailLink
          href="/"
          icon={<Plus size={20} aria-hidden="true" />}
          label={t("editor", "railNew")}
          hint="New project"
        />
        <RailLink
          href="/"
          icon={<Home size={20} aria-hidden="true" />}
          label={t("editor", "railHome")}
          hint="Home"
        />
        <RailLink
          href="/projects"
          icon={<FolderOpen size={20} aria-hidden="true" />}
          label={t("editor", "railProjects")}
          hint="Projects"
          active
        />
        <RailLink
          href="/settings"
          icon={<Settings size={20} aria-hidden="true" />}
          label={t("editor", "railSettings")}
          hint="Settings"
        />

        <div className="editor-rail-spacer" />

        <button
          type="button"
          className="editor-rail-item"
          onClick={() => setRailPinned(!railPinned)}
          aria-pressed={railPinned}
          aria-label={railPinned ? t("editor", "railUnpin") : t("editor", "railPin")}
          title={
            railPinned
              ? `${t("editor", "railUnpin")} (Unpin rail)`
              : `${t("editor", "railPin")} (Pin rail open)`
          }
        >
          {railPinned ? (
            <PinOff size={20} aria-hidden="true" />
          ) : (
            <Pin size={20} aria-hidden="true" />
          )}
          <span className="editor-rail-label font-khmer">
            {railPinned ? t("editor", "railUnpin") : t("editor", "railPin")}
          </span>
        </button>

        <button
          ref={triggerRef}
          type="button"
          className="editor-rail-item"
          onClick={toggle}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={t("editor", "railEngine")}
          title={`${t("editor", "railEngine")} (Engine status — CamDub Studio v3.0)`}
        >
          <span className="editor-rail-dot-wrap" aria-hidden="true">
            <span className="editor-rail-engine-dot" data-status={status} />
          </span>
          <span className="editor-rail-label font-khmer">
            {t("editor", "railEngine")}
          </span>
        </button>
      </div>

      {open ? (
        <div
          ref={panelRef}
          role="dialog"
          aria-label={t("editor", "engineTitle")}
          className={PANEL_CLASS}
          style={style}
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--editor-border)] px-3 py-2.5">
            <span className="font-khmer text-sm font-semibold">
              {t("editor", "engineTitle")}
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

          <div className="px-1 py-1.5">
            {rows.map((row) => (
              <div key={row.label} className="editor-engine-row">
                <span
                  className="editor-engine-dot"
                  data-status={row.online ? "online" : "offline"}
                  aria-hidden="true"
                />
                <span className="editor-engine-row-name font-khmer">
                  {row.label}
                </span>
                <span className="editor-engine-state font-khmer">
                  {row.online
                    ? t("editor", "engineOnline")
                    : t("editor", "engineOffline")}
                </span>
              </div>
            ))}
          </div>

          {!health && healthLoaded ? (
            <div className="editor-engine-note font-khmer">
              {t("editor", "engineOfflineHint")}
              <code>
                python -m uvicorn main:app --app-dir backend --port 8000
              </code>
            </div>
          ) : null}

          {llmFix ? (
            <div className="editor-engine-note font-khmer">{llmFix}</div>
          ) : null}

          {blockers.length > 0 ? (
            <div className="editor-engine-note font-khmer">
              {blockers.map((blocker, index) => (
                <p key={index}>
                  {blocker.fix_km || blocker.label || blocker.error}
                </p>
              ))}
            </div>
          ) : null}

          <div className="editor-engine-actions">
            <button
              type="button"
              onClick={() => void loadHealth()}
              className="btn btn-ghost btn-sm"
              title={`${t("editor", "engineRecheck")} (Recheck)`}
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span className="font-khmer">{t("editor", "engineRecheck")}</span>
            </button>
            <Link
              href="/settings?setup=1"
              className="btn btn-soft btn-sm"
              onClick={close}
              title={`${t("editor", "engineOpenSettings")} (Open settings)`}
            >
              <Settings size={13} aria-hidden="true" />
              <span className="font-khmer">
                {t("editor", "engineOpenSettings")}
              </span>
            </Link>
          </div>
        </div>
      ) : null}
    </nav>
  );
}
