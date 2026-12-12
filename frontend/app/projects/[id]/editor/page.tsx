"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  BookOpen,
  Captions,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Download,
  Expand,
  FolderInput,
  FolderOpen,
  Image,
  Languages,
  Loader2,
  Lock,
  Mic,
  PanelRight,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Sparkles,
  Trash2,
  TriangleAlert,
  Volume2,
  VolumeX,
  Wand2,
  Wrench,
  X,
} from "lucide-react";
import { Modal } from "@/components/Modal";
import { EmptyState } from "@/components/EmptyState";
import { SegmentList } from "@/components/editor/SegmentList";
import { Inspector } from "@/components/editor/Inspector";
import { Timeline } from "@/components/editor/Timeline";
import { VideoStage } from "@/components/editor/VideoStage";
import { CaptionBranding } from "@/components/editor/CaptionBranding";
import { useToast } from "@/components/ToastProvider";
import {
  EditorAiMenu,
  EditorFileMenu,
  EditorPipelinePopover,
} from "@/components/editor/EditorTopBar";
import { api } from "@/lib/api";
import { useEditorStore } from "@/stores/useEditorStore";
import { FALLBACK_META } from "@/lib/meta";
import type { CopyrightCheck, GlossaryEntry, Health, Segment, Settings as SettingsType } from "@/lib/types";
import { cn, formatTime } from "@/lib/utils";
import { DEFAULT_EDITOR_DESIGN, readEditorDesign, saveEditorDesign, type EditorDesign } from "@/lib/editorDesign";
import { EDITOR_COUNT_OVERLAP_NOTE, selectEditorCounts } from "@/lib/editorCounts";
import { EDITOR_GEOMETRY } from "@/lib/editorTokens";
import { t } from "@/lib/i18n";
import { NotificationBell } from "@/components/editor/EditorShell";
import { EditorPreviewHeader } from "@/components/editor/EditorPreviewHeader";
import {
  ReferenceExportPanel,
  ReferenceLeftTabs,
  ReferenceMonitor,
  ReferenceSidebar,
  ReferenceTimelineToolbar,
  ReferenceTopBar,
  type ReferenceExportState,
  type ReferenceLeftTab,
  type ReferenceSidebarAction,
} from "@/components/editor/ReferenceLayout";
import {
  selectPipelineSnapshot,
  type ReferenceStageKey,
  type ReferenceWorker,
} from "@/lib/editorPipeline";
import { usePipelineStore } from "@/stores/usePipelineStore";
import {
  EditorBulkBar,
  EditorLinesToolbar,
} from "@/components/editor/EditorLinesPanel";
import {
  TimelineOverview,
  type TimelineView,
} from "@/components/editor/TimelineOverview";
import {
  useEditorShellStore,
  type EditorMobileTab,
} from "@/stores/useEditorShellStore";

// Reference-layout rebuild (Video Dubber structure, CamDub design system):
// icon sidebar + top bar with stage selection, pipeline monitor / lines
// tabs on the left, centre preview with one transport, export options /
// Inspector / captions tabs on the right, full-width V/A/S/A2/FX timeline.
// Every handler, modal and API below is the existing CamDub editor logic;
// only the arrangement and the pipeline/export panels are new.

// Source-language code (project.language) -> Khmer label. Unknown codes
// fall back to the raw code so nothing is ever invented.
const SOURCE_LANG_LABELS: Record<string, string> = {
  zh: "ចិន",
  "zh-CN": "ចិន",
  "zh-TW": "ចិន",
  en: "អង់គ្លេស",
  ja: "ជប៉ុន",
  ko: "កូរ៉េ",
  th: "ថៃ",
  vi: "វៀតណាម",
};

// Real tts_status values (backend/pipeline/tts.py + db.py default):
// "pending" (default), "synthesizing", "ready", "error". Inspector also
// treats "failed" as a failure. Only "ready" counts as ready.


function formatReferenceTime(seconds: number, withHours: boolean): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const millis = Math.floor((safe - Math.floor(safe)) * 1000);
  const mm = String(withHours ? minutes : Math.floor(safe / 60)).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  const ms = String(millis).padStart(3, "0");
  return withHours ? `${String(hours).padStart(2, "0")}:${mm}:${ss}.${ms}` : `${mm}:${ss}.${ms}`;
}

export default function EditorPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id as string;
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast } = useToast();

  const payload = useEditorStore((state) => state.payload);
  const loading = useEditorStore((state) => state.loading);
  const error = useEditorStore((state) => state.error);
  const selectedId = useEditorStore((state) => state.selectedId);
  const query = useEditorStore((state) => state.query);
  const speakerFilter = useEditorStore((state) => state.speakerFilter);
  const refineMode = useEditorStore((state) => state.refineMode);
  const saveStates = useEditorStore((state) => state.saveStates);
  const lastSavedAt = useEditorStore((state) => state.lastSavedAt);
  const load = useEditorStore((state) => state.load);
  const select = useEditorStore((state) => state.select);
  const setQuery = useEditorStore((state) => state.setQuery);
  const setSpeakerFilter = useEditorStore((state) => state.setSpeakerFilter);
  const setRefineMode = useEditorStore((state) => state.setRefineMode);
  const patchLocal = useEditorStore((state) => state.patchLocal);

  const [refineAllOpen, setRefineAllOpen] = useState(false);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [bulkMode, setBulkMode] = useState("natural");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [glossaryDraft, setGlossaryDraft] = useState<GlossaryEntry[]>([]);
  const [glossarySaving, setGlossarySaving] = useState(false);
  const [refiningId, setRefiningId] = useState<number | null>(null);
  const [regenId, setRegenId] = useState<number | null>(null);
  const [seek, setSeek] = useState<{ time: number; nonce: number } | null>(null);
  const [videoTime, setVideoTime] = useState(0);
  const videoTimeRef = useRef(0);
  const [playbackCommand, setPlaybackCommand] = useState<{ action: "toggle-play" | "toggle-dub"; nonce: number } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const issuesOnly = searchParams.get("issues") === "1";
  const [leftTab, setLeftTab] = useState<"segments" | "captions">("segments");
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [zoom, setZoom] = useState(1);
  // Phase 7 — zoom has ONE source of truth: this page state. The
  // action-bar slider and the Timeline's own zoom buttons both read this
  // value and both write through handleZoomChange, which owns the 0.5–4
  // range and the 0.25 step (the Timeline clamps/rounds the same way, so
  // applying the rule twice is a no-op). The Timeline keeps no zoom state
  // of its own any more.
  const handleZoomChange = useCallback((value: number) => {
    setZoom(Math.min(4, Math.max(0.5, Math.round(value / 0.25) * 0.25)));
  }, []);
  // Phase 7 — overview viewport: the Timeline reports its visible window
  // (quantized to 0.5% steps) and the overview strip draws it; dragging
  // the strip's window sends a scroll request back (px + nonce, like the
  // seek {time, nonce} pattern below).
  const [timelineView, setTimelineView] = useState<TimelineView | null>(null);
  const [overviewScroll, setOverviewScroll] = useState<{ px: number; nonce: number } | null>(null);
  // Phase 9 — stable seek/scroll callbacks (see the note above): the
  // Timeline + overview memoize on these, so they must keep identity
  // across playhead ticks. setSeek / setOverviewScroll are setState
  // functions, stable by definition.
  const handleSeek = useCallback((time: number) => {
    setSeek({ time, nonce: Date.now() });
  }, []);
  const handleOverviewScroll = useCallback((px: number) => {
    setOverviewScroll({ px, nonce: Date.now() });
  }, []);
  // Playback state (Phase 4): speed, volumes and the dub/background mutes
  // live in the persisted shell store (useEditorShellStore) so they survive
  // a reload. Captions mute stays local — it only hides the caption overlay.
  const playbackRate = useEditorShellStore((state) => state.playbackRate);
  const setPlaybackRate = useEditorShellStore((state) => state.setPlaybackRate);
  const dubVolume = useEditorShellStore((state) => state.dubVolume);
  const setDubVolume = useEditorShellStore((state) => state.setDubVolume);
  const backgroundVolume = useEditorShellStore((state) => state.backgroundVolume);
  const setBackgroundVolume = useEditorShellStore((state) => state.setBackgroundVolume);
  const shellMutedDub = useEditorShellStore((state) => state.mutedDub);
  const setShellMutedDub = useEditorShellStore((state) => state.setMutedDub);
  const shellMutedBackground = useEditorShellStore((state) => state.mutedBackground);
  const setShellMutedBackground = useEditorShellStore((state) => state.setMutedBackground);
  const [mutedCaptions, setMutedCaptions] = useState(false);
  // The page-level mute object keeps its existing shape, so Timeline, the
  // solo rules and the rail/transport mute buttons need no other change.
  const muted = { dub: shellMutedDub, background: shellMutedBackground, captions: mutedCaptions };
  // Editor shell layout (Phase 2): persisted sizes + the shell root ref the
  // splitters write CSS variables onto during a drag.
  const shellLeftWidth = useEditorShellStore((state) => state.leftWidth);
  const shellDockHeight = useEditorShellStore((state) => state.dockHeight);
  const shellDockCollapsed = useEditorShellStore((state) => state.dockCollapsed);
  const shellSetDockCollapsed = useEditorShellStore((state) => state.setDockCollapsed);
  // Preview column sizing (v3): the store defaults to 32% of the viewport
  // on first load; min 360px, max 42% of the viewport. The effective
  // width is clamped to the CURRENT viewport so resizing smaller never
  // leaves the preview over the max.
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window === "undefined" ? 1920 : window.innerWidth,
  );
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const previewMax = Math.max(
    EDITOR_GEOMETRY.leftWidthMin,
    Math.round(viewportWidth * 0.42),
  );
  const effectiveLeftWidth = Math.min(shellLeftWidth, previewMax);
  // Phase 8 — mobile tab (<1024px): which real panel the tab layout
  // shows. Persisted in the shell store, so the last tab is remembered.
  const mobileTab = useEditorShellStore((state) => state.mobileTab);
  const setMobileTab = useEditorShellStore((state) => state.setMobileTab);
  const shellRootRef = useRef<HTMLDivElement | null>(null);
  const [solo, setSolo] = useState({ dub: false, background: false, captions: false });

  const timers = useRef<Record<number, number>>({});
  const pendingEdits = useRef<Record<number, string>>({});
  const saveRequests = useRef<Record<number, Promise<void>>>({});
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const [preparingExport, setPreparingExport] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [design, setDesign] = useState<EditorDesign>(DEFAULT_EDITOR_DESIGN);
  // Reference-layout state: engine health/settings for the monitor, the
  // four stage checkboxes, panel tabs and timeline toggles.
  const [health, setHealth] = useState<Health | null>(null);
  const [settings, setSettings] = useState<SettingsType | null>(null);
  const [selectedStages, setSelectedStages] = useState<ReadonlySet<ReferenceStageKey>>(
    () => new Set<ReferenceStageKey>(["transcribe", "translate", "tts", "export"]),
  );
  const [sidebarActive, setSidebarActive] = useState<ReferenceSidebarAction>("monitor");
  const [leftTabRef, setLeftTabRef] = useState<ReferenceLeftTab>("all");
  const [rightTab, setRightTab] = useState<"export" | "inspector" | "captions">("export");
  const [followTimeline, setFollowTimeline] = useState(true);
  const [snapTimeline, setSnapTimeline] = useState(true);
  const [syncPreview, setSyncPreview] = useState(true);
  const [startBusy, setStartBusy] = useState(false);
  const [logBusy, setLogBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState("រួចរាល់");
  const [exportLog, setExportLog] = useState<string[]>([]);
  const [copyrightCheck, setCopyrightCheck] = useState<CopyrightCheck | null>(null);
  const [copyrightAcknowledged, setCopyrightAcknowledged] = useState(false);
  const [exportState, setExportState] = useState<ReferenceExportState>({
    format: "mp4",
    burn: true,
    chinese: false,
    includeSource: false,
    quality: "original",
    volume: 12,
    cover: false,
    coverMode: "blur",
    autoFix: true,
    exportAnyway: false,
  });
  const exportCancelRef = useRef(false);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const setPipelineSnapshot = usePipelineStore((state) => state.setSnapshot);
  // Client-side text-edit history for Timeline Undo/Redo (no history API).
  const textUndoRef = useRef<Array<{ id: number; text: string }>>([]);
  const textRedoRef = useRef<Array<{ id: number; text: string }>>([]);
  const lastTextEditRef = useRef<{ id: number; at: number } | null>(null);
  const suppressHistoryRef = useRef(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const designRef = useRef(design);
  const designSaveTimer = useRef<number | null>(null);
  designRef.current = design;

  const persistText = useCallback((segmentId: number, text: string) => {
    const previous = saveRequests.current[segmentId] || Promise.resolve();
    const request = previous
      .catch(() => undefined)
      .then(() =>
        useEditorStore.getState().persistSegment(segmentId, { text_km_final: text })
      );
    saveRequests.current[segmentId] = request;
    void request.then(
      () => {
        if (saveRequests.current[segmentId] === request) {
          delete saveRequests.current[segmentId];
        }
      },
      () => {
        if (saveRequests.current[segmentId] === request) {
          if (pendingEdits.current[segmentId] === undefined) {
            pendingEdits.current[segmentId] = text;
          }
          delete saveRequests.current[segmentId];
        }
      }
    );
    return request;
  }, []);

  const flushPendingEdits = useCallback(async () => {
    while (true) {
      const pending = Object.entries(pendingEdits.current);
      for (const [rawId] of pending) {
        const segmentId = Number(rawId);
        if (timers.current[segmentId]) {
          window.clearTimeout(timers.current[segmentId]);
          delete timers.current[segmentId];
        }
        delete pendingEdits.current[segmentId];
      }
      const requests = Object.values(saveRequests.current);
      const writes = pending.map(([rawId, text]) => persistText(Number(rawId), text));
      if (requests.length === 0 && writes.length === 0) return;
      await Promise.all([...requests, ...writes]);
    }
  }, [persistText]);

  useEffect(() => {
    load(id);
  }, [id, load]);

  const refreshEngines = useCallback(async () => {
    const [healthResult, settingsResult] = await Promise.allSettled([
      api.health(),
      api.settings(),
    ]);
    if (healthResult.status === "fulfilled") setHealth(healthResult.value);
    if (settingsResult.status === "fulfilled") setSettings(settingsResult.value.settings);
  }, []);

  useEffect(() => {
    void refreshEngines();
    const timer = window.setInterval(() => void refreshEngines(), 15000);
    return () => window.clearInterval(timer);
  }, [refreshEngines]);

  useEffect(() => {
    setDesign(readEditorDesign(id));
  }, [id]);

  // Mirror the persisted shell sizes onto CSS variables so the grid (and the
  // splitters during a drag) can read them. The preview width is the
  // effective (viewport-clamped) one. `payload` is a dependency because
  // the shell root only mounts after the project loads — without it this
  // effect runs once against the loading skeleton (ref null) and the
  // variables are never set, leaving the tokens.css fallbacks in charge.
  useEffect(() => {
    const el = shellRootRef.current;
    if (!el) return;
    el.style.setProperty("--editor-left-width", `${effectiveLeftWidth}px`);
    el.style.setProperty("--editor-dock-height", `${shellDockHeight}px`);
  }, [effectiveLeftWidth, shellDockHeight, payload]);

  const updateDesign = useCallback((patch: Partial<EditorDesign>) => {
    setDesign((current) => {
      const next = { ...current, ...patch };
      designRef.current = next;
      if (designSaveTimer.current !== null) window.clearTimeout(designSaveTimer.current);
      designSaveTimer.current = window.setTimeout(() => {
        try { saveEditorDesign(id, next); } catch { toastRef.current("error", "មិនអាចរក្សាទុករចនាប័ទ្មបានទេ"); }
        designSaveTimer.current = null;
      }, 140);
      return next;
    });
  }, [id]);

  useEffect(() => () => {
    if (designSaveTimer.current !== null) window.clearTimeout(designSaveTimer.current);
    try { saveEditorDesign(id, designRef.current); } catch { /* best-effort final save */ }
  }, [id]);

  useEffect(() => {
    setGlossaryDraft(payload?.glossary || []);
  }, [payload?.glossary]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 4000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    return () => {
      Object.values(timers.current).forEach((timer) => window.clearTimeout(timer));
      Object.keys(timers.current).forEach((segmentId) => delete timers.current[Number(segmentId)]);
      Object.entries(pendingEdits.current).forEach(([segId, text]) => {
        delete pendingEdits.current[Number(segId)];
        persistText(Number(segId), text).catch((err) =>
          toastRef.current(
            "error",
            err instanceof Error ? err.message : "មិនអាចរក្សាទុកអត្ថបទបានទេ"
          )
        );
      });
    };
  }, [persistText]);

  const segments = payload?.segments || [];
  const speakers = payload?.speakers || [];
  const flags = payload?.flags || [];
  const blockingFlagKinds = new Set(["missing_translation", "foreign_script", "meaning", "numbers", "glossary"]);
  const flaggedSegmentIds = useMemo(
    () => new Set(flags.filter((flag) => blockingFlagKinds.has(flag.kind)).map((flag) => flag.segment_id)),
    [flags]
  );

  const filteredSegments = useMemo(() => {
    const term = query.trim().toLowerCase();
    return segments.filter((segment) => {
      const matchesSpeaker =
        speakerFilter === "all" || segment.speaker_id === speakerFilter;
      const matchesIssue = !issuesOnly || flaggedSegmentIds.has(segment.id);
      const matchesQuery =
        !term ||
        segment.text_zh.toLowerCase().includes(term) ||
        (segment.text_km_final || "").toLowerCase().includes(term) ||
        (segment.text_km_draft || "").toLowerCase().includes(term);
      return matchesSpeaker && matchesQuery && matchesIssue;
    });
  }, [segments, query, speakerFilter, issuesOnly, flaggedSegmentIds]);

  const selected = segments.find((segment) => segment.id === selectedId) || null;
  const savingCount = Object.values(saveStates).filter((value) => value === "saving").length;
  // P2 — the single source of truth for counts (lib/editorCounts.ts).
  const counts = useMemo(() => selectEditorCounts(segments, flaggedSegmentIds), [segments, flaggedSegmentIds]);
  const { locked: lockedCount, refined: refinedCount } = counts;
  const project = payload?.project;
  const coverage = project?.coverage ?? 0;
  const { ready: readyCount, needsRetry: needsRetryCount } = counts;
  const sourceLangLabel =
    (project?.language && SOURCE_LANG_LABELS[project.language]) || project?.language || "—";
  useEffect(() => {
    if (issuesOnly && filteredSegments.length && !filteredSegments.some((segment) => segment.id === selectedId)) {
      select(filteredSegments[0].id);
    }
  }, [issuesOnly, filteredSegments, selectedId, select]);

  const selectAndSeek = useCallback((segmentId: number) => {
    select(segmentId);
    // Explicit line selection (list, timeline, keyboard) opens the
    // Inspector tab so row <-> preview <-> Inspector stay in sync.
    setRightTab("inspector");
    const segment = segments.find((item) => item.id === segmentId);
    if (segment && syncPreview) setSeek({ time: segment.start, nonce: Date.now() });
  }, [select, segments, syncPreview]);
  // Phase 9 — stable select-by-string-id callback for the Timeline (see
  // the note above; it must live here, after selectAndSeek).
  const handleSelectSegmentId = useCallback(
    (segmentId: string) => selectAndSeek(Number(segmentId)),
    [selectAndSeek],
  );

  const duration = project?.duration || (segments.length ? Math.max(...segments.map((segment) => segment.end)) : 0);

  const goToPrevSegment = useCallback(() => {
    if (!filteredSegments.length) return;
    const index = filteredSegments.findIndex((segment) => segment.id === selectedId);
    const target = index <= 0 ? filteredSegments[0] : filteredSegments[index - 1];
    if (target) selectAndSeek(target.id);
  }, [filteredSegments, selectedId, selectAndSeek]);

  const goToNextSegment = useCallback(() => {
    if (!filteredSegments.length) return;
    const index = filteredSegments.findIndex((segment) => segment.id === selectedId);
    const target = index < 0 ? filteredSegments[0] : filteredSegments[Math.min(filteredSegments.length - 1, index + 1)];
    if (target) selectAndSeek(target.id);
  }, [filteredSegments, selectedId, selectAndSeek]);

  const togglePlay = useCallback(() => {
    setPlaybackCommand({ action: "toggle-play", nonce: Date.now() });
    setIsPlaying((value) => !value);
  }, []);

  const handleToggleMute = useCallback((track: "dub" | "background" | "captions") => {
    if (track === "dub") setShellMutedDub(!shellMutedDub);
    else if (track === "background") setShellMutedBackground(!shellMutedBackground);
    else setMutedCaptions((value) => !value);
  }, [shellMutedDub, shellMutedBackground, setShellMutedDub, setShellMutedBackground]);

  const handleToggleSolo = useCallback((track: "dub" | "background" | "captions") => {
    setSolo((current) => ({ ...current, [track]: !current[track] }));
  }, []);

  // Solo rule: when any track is soloed, every non-soloed track is silenced.
  const anySolo = solo.dub || solo.background || solo.captions;
  const effectiveMutedDub = muted.dub || (anySolo && !solo.dub);
  const effectiveMutedBackground = muted.background || (anySolo && !solo.background);
  const effectiveCaptionsHidden = muted.captions || (anySolo && !solo.captions);

  const handleVideoTimeUpdate = useCallback((time: number) => {
    videoTimeRef.current = time;
    setVideoTime(time);
  }, []);

  // Credit-studio preview: seek the stage video to the credit start.
  const handlePreviewEffect = useCallback((start: number) => {
    setSeek({ time: start, nonce: Date.now() });
  }, []);

  const [relinking, setRelinking] = useState(false);
  const handleRelinkSource = useCallback(
    async (file: File) => {
      if (relinking) return;
      setRelinking(true);
      try {
        await api.relinkSource(id, file);
        await load(id);
        toast("success", "បានភ្ជាប់វីដេអូដើមមកវិញហើយ។", "ភ្ជាប់វីដេអូឡើងវិញ");
      } catch (err) {
        toast(
          "error",
          err instanceof Error ? err.message : "ភ្ជាប់វីដេអូឡើងវិញមិនបានសម្រេច",
          "ភ្ជាប់វីដេអូឡើងវិញ",
          { action: { label: "ព្យាយាមម្តងទៀត (Retry)", onClick: () => void handleRelinkSource(file) } },
        );
      } finally {
        setRelinking(false);
      }
    },
    [id, load, relinking, toast],
  );

  const runVerify = async () => {
    setVerifying(true);
    try {
      const result = await api.verify(id);
      await load(id);
      const pct = (result.coverage * 100).toFixed(1);
      if (result.coverage >= 1 && result.flags.length === 0) {
        toast("success", `គ្របដណ្តប់ ${pct}% និងគ្មានបញ្ហា`, "ផ្ទៀងផ្ទាត់រួច");
      } else {
        toast("info", `គ្របដណ្តប់ ${pct}% · សញ្ញា ${result.flags.length}`, "ត្រូវការពិនិត្យ");
      }
    } catch (err) {
      toast(
        "error",
        err instanceof Error ? err.message : "មិនអាចផ្ទៀងផ្ទាត់បានទេ",
        "ពិនិត្យ AI បរាជ័យ",
        { action: { label: "ព្យាយាមម្តងទៀត (Retry)", onClick: () => void runVerify() } },
      );
    } finally {
      setVerifying(false);
    }
  };

  const handleTextChange = useCallback((segmentId: number, text: string) => {
    if (!suppressHistoryRef.current) {
      const nowMs = Date.now();
      const last = lastTextEditRef.current;
      if (!last || last.id !== segmentId || nowMs - last.at > 1500) {
        const current = useEditorStore
          .getState()
          .payload?.segments.find((segment) => segment.id === segmentId);
        if (current && current.text_km_final !== text) {
          textUndoRef.current = [
            ...textUndoRef.current.slice(-99),
            { id: segmentId, text: current.text_km_final },
          ];
          textRedoRef.current = [];
          setHistoryVersion((value) => value + 1);
        }
      }
      lastTextEditRef.current = { id: segmentId, at: nowMs };
    }
    patchLocal(segmentId, {
      text_km_final: text,
      tts_path: null,
      tts_status: "pending",
      audio_url: null,
    });
    pendingEdits.current[segmentId] = text;
    if (timers.current[segmentId]) window.clearTimeout(timers.current[segmentId]);
    timers.current[segmentId] = window.setTimeout(() => {
      delete timers.current[segmentId];
      if (pendingEdits.current[segmentId] !== text) return;
      delete pendingEdits.current[segmentId];
      persistText(segmentId, text)
        .catch((err) =>
          toast("error", err instanceof Error ? err.message : "មិនអាចរក្សាទុកអត្ថបទបានទេ")
        );
    }, 650);
  }, [patchLocal, persistText, toast]);

  // Save now (File menu — Phase 3): the existing autosave flush path —
  // the same two saves openExport runs before routing. No new API.
  const handleSaveNow = useCallback(async () => {
    try {
      if (designSaveTimer.current !== null) window.clearTimeout(designSaveTimer.current);
      saveEditorDesign(id, designRef.current);
      designSaveTimer.current = null;
      await flushPendingEdits();
      toast("success", "បានរក្សាទុកការកែប្រែទាំងអស់", "បានរក្សាទុក");
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចរក្សាទុកបានទេ");
    }
  }, [flushPendingEdits, id, toast]);

  const openExport = async () => {
    setPreparingExport(true);
    try {
      if (designSaveTimer.current !== null) window.clearTimeout(designSaveTimer.current);
      saveEditorDesign(id, designRef.current);
      designSaveTimer.current = null;
      await flushPendingEdits();
      router.push(`/projects/${id}/export`);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចរក្សាទុកអត្ថបទបានទេ");
    } finally {
      setPreparingExport(false);
    }
  };

  const handleRefine = useCallback(async (segment: Segment) => {
    if (segment.locked) {
      toast("info", "ប្រយោគនេះត្រូវបានចាក់សោ — សូមដោះសោជាមុនសិន");
      return;
    }
    setRefiningId(segment.id);
    try {
      await useEditorStore.getState().refineSegment(segment.id);
      toast("success", `បាន Refine ប្រយោគ #${segment.idx + 1}`, "AI Refine");
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Refine មិនបានសម្រេច");
    } finally {
      setRefiningId(null);
    }
  }, [toast]);

  const handleRegen = useCallback(async (segment: Segment) => {
    if (segment.locked) {
      toast("info", "ប្រយោគនេះត្រូវបានចាក់សោ");
      return;
    }
    setRegenId(segment.id);
    try {
      await flushPendingEdits();
      await useEditorStore.getState().regenerateTts(segment.id);
      toast("success", `បានបង្កើតសំឡេងឡើងវិញសម្រាប់ #${segment.idx + 1}`, "TTS");
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចបង្កើតសំឡេងបានទេ");
    } finally {
      setRegenId(null);
    }
  }, [flushPendingEdits, toast]);

  const handleToggleLock = useCallback(async (segment: Segment) => {
    try {
      await useEditorStore.getState().persistSegment(segment.id, { locked: !segment.locked });
      toast(
        "info",
        segment.locked ? "បានដោះសោប្រយោគ" : "បានចាក់សោប្រយោគ — Refine នឹងរំលងវា",
        segment.locked ? "Unlocked" : "Locked"
      );
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចផ្លាស់ប្តូរស្ថានភាពបានទេ");
    }
  }, [toast]);

  const handleSpeakerChange = useCallback(async (segment: Segment, speakerId: string) => {
    try {
      await useEditorStore.getState().persistSegment(segment.id, { speaker_id: speakerId });
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចប្តូរតួអង្គបានទេ");
    }
  }, [toast]);

  // ── Bulk selection (Phase 5) ─────────────────────────────────────────
  // The row checkbox in SegmentList used to mean "select this line for
  // the Inspector" (checked === selectedId). It is now the bulk checkbox:
  // row clicks still select a line, the checkbox toggles membership in
  // this set. The set holds segment ids only.
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<number>>(new Set<number>());
  const [bulkBarBusy, setBulkBarBusy] = useState(false);
  // Bulk "generate missing" progress (Phase 6): null when idle, else the
  // real done/total of the running sequential run — the action bar shows
  // this live, and the ready progress bar moves as lines become ready.
  const [bulkGenProgress, setBulkGenProgress] = useState<{ done: number; total: number } | null>(null);

  // Prune ids whose segment is gone (e.g. after a reload with new data).
  // Returning `current` unchanged avoids a re-render loop when nothing
  // was pruned (segments gets a new array identity on every persist).
  useEffect(() => {
    setCheckedIds((current) => {
      let changed = false;
      const next = new Set<number>();
      for (const id of current) {
        if (segments.some((segment) => segment.id === id)) next.add(id);
        else changed = true;
      }
      return changed ? next : current;
    });
  }, [segments]);

  const checkedSegments = useMemo(
    () => segments.filter((segment) => checkedIds.has(segment.id)),
    [segments, checkedIds]
  );
  const checkedLockedCount = useMemo(
    () => checkedSegments.filter((segment) => segment.locked).length,
    [checkedSegments]
  );

  const handleToggleChecked = useCallback((segmentId: number) => {
    setCheckedIds((current) => {
      const next = new Set(current);
      if (next.has(segmentId)) next.delete(segmentId);
      else next.add(segmentId);
      return next;
    });
  }, []);

  const handleToggleCheckedAll = useCallback((ids: number[]) => {
    setCheckedIds((current) => {
      const allChecked = ids.length > 0 && ids.every((id) => current.has(id));
      const next = new Set(current);
      if (allChecked) for (const id of ids) next.delete(id);
      else for (const id of ids) next.add(id);
      return next;
    });
  }, []);

  const handleClearChecked = useCallback(() => setCheckedIds(new Set<number>()), []);

  // Bulk actions run the REAL single-line handlers one line at a time
  // (sequential await — the backend has no bulk endpoint). Locked lines
  // are skipped, exactly like the per-row buttons. One summary toast at
  // the end; a failure on one line is reported and the rest still run.
  const handleBulkRefine = useCallback(async () => {
    const targets = checkedSegments.filter((segment) => !segment.locked);
    if (targets.length === 0) {
      toast("info", "ប្រយោគដែលបានជ្រើសទាំងអស់ត្រូវបានចាក់សោ — គ្មានអ្វីត្រូវ Refine ទេ");
      return;
    }
    setBulkBarBusy(true);
    let done = 0;
    let failed = 0;
    try {
      for (const segment of targets) {
        try {
          await useEditorStore.getState().refineSegment(segment.id);
          done += 1;
        } catch {
          failed += 1;
        }
      }
      if (failed > 0) {
        toast("error", `បាន Refine ${done} ប្រយោគ · បរាជ័យ ${failed} ប្រយោគ`, "Refine ជាក្រុម");
      } else {
        toast("success", `បាន Refine ${done} ប្រយោគ`, "Refine ជាក្រុម");
      }
    } finally {
      setBulkBarBusy(false);
    }
  }, [checkedSegments, toast]);

  const handleBulkRegen = useCallback(async () => {
    const targets = checkedSegments.filter((segment) => !segment.locked);
    if (targets.length === 0) {
      toast("info", "ប្រយោគដែលបានជ្រើសទាំងអស់ត្រូវបានចាក់សោ — គ្មានអ្វីត្រូវបង្កើតសំឡេងទេ");
      return;
    }
    setBulkBarBusy(true);
    let done = 0;
    let failed = 0;
    try {
      await flushPendingEdits();
      for (const segment of targets) {
        try {
          await useEditorStore.getState().regenerateTts(segment.id);
          done += 1;
        } catch {
          failed += 1;
        }
      }
      if (failed > 0) {
        toast("error", `បានបង្កើតសំឡេង ${done} ប្រយោគ · បរាជ័យ ${failed} ប្រយោគ`, "បង្កើតសំឡេងជាក្រុម");
      } else {
        toast("success", `បានបង្កើតសំឡេង ${done} ប្រយោគ`, "បង្កើតសំឡេងជាក្រុម");
      }
    } finally {
      setBulkBarBusy(false);
    }
  }, [checkedSegments, flushPendingEdits, toast]);

  const handleBulkToggleLock = useCallback(async () => {
    if (checkedSegments.length === 0) return;
    setBulkBarBusy(true);
    let done = 0;
    let failed = 0;
    try {
      for (const segment of checkedSegments) {
        try {
          await useEditorStore.getState().persistSegment(segment.id, { locked: !segment.locked });
          done += 1;
        } catch {
          failed += 1;
        }
      }
      if (failed > 0) {
        toast("error", `បានប្តូរស្ថានភាពចាក់សោ ${done} ប្រយោគ · បរាជ័យ ${failed} ប្រយោគ`, "ចាក់សោជាក្រុម");
      } else {
        toast("success", `បានប្តូរស្ថានភាពចាក់សោ ${done} ប្រយោគ`, "ចាក់សោជាក្រុម");
      }
    } finally {
      setBulkBarBusy(false);
    }
  }, [checkedSegments, toast]);

  // ── Generate missing voices (Phase 6) ──────────────────────────────────
  // The action bar's "Generate N missing" scope (F34): every line with no
  // voice yet (P2 counts.missing = total − ready), minus locked lines.
  // There is NO bulk endpoint — this runs the real regenerateTts handler
  // once per line, sequentially, exactly like the Phase 5 bulk actions.
  // Progress is real: bulkGenProgress (done/total) drives the action-bar
  // text, each row shows its save/regeneration state as it is processed,
  // and the ready progress bar moves as lines become ready. `done` counts
  // every finished attempt (success + failure), so the live text reaches
  // total even when a line fails — a failure must never stall the count.
  // One summary toast at the end; a failure on one line is reported and
  // the rest still run.
  // Cancel (v3 step 2): the status bar's cancel button flips this ref;
  // the loop checks it between lines. The in-flight regenerateTts call
  // is not aborted — it finishes, then the loop stops.
  const bulkGenCancelRef = useRef(false);
  const handleCancelBulkGen = useCallback(() => {
    bulkGenCancelRef.current = true;
  }, []);
  const handleBulkGenerateMissing = useCallback(async () => {
    if (bulkGenProgress !== null || regenId !== null) return;
    // v3.0: missing = dialogue line without a real voice FILE (a "ready"
    // DB flag with a deleted file must regenerate; non-dialogue never).
    const isMissingVoice = (segment: Segment) =>
      !segment.non_dialogue && !(segment.tts_status === "ready" && segment.audio_url);
    const targets = segments.filter(
      (segment) => isMissingVoice(segment) && !segment.locked,
    );
    const skippedLocked = segments.filter(
      (segment) => isMissingVoice(segment) && segment.locked,
    ).length;
    if (targets.length === 0) {
      toast(
        "info",
        skippedLocked > 0
          ? `ប្រយោគដែលមិនទាន់មានសំឡេង ${skippedLocked} ត្រូវបានចាក់សោ — គ្មានអ្វីត្រូវបង្កើតទេ`
          : "ប្រយោគទាំងអស់មានសំឡេងរួចរាល់ហើយ",
      );
      return;
    }
    bulkGenCancelRef.current = false;
    setBulkGenProgress({ done: 0, total: targets.length });
    let done = 0;
    let failed = 0;
    try {
      await flushPendingEdits();
      for (const segment of targets) {
        if (bulkGenCancelRef.current) break;
        try {
          await useEditorStore.getState().regenerateTts(segment.id);
          done += 1;
        } catch {
          failed += 1;
        }
        setBulkGenProgress({ done: done + failed, total: targets.length });
      }
      const skippedNote =
        skippedLocked > 0 ? ` · រំលង ${skippedLocked} ប្រយោគចាក់សោ` : "";
      if (bulkGenCancelRef.current) {
        toast(
          "info",
          `${t("editor", "bulkGenCancelled")} · ${done + failed}/${targets.length}${skippedNote}`,
          "បង្កើតសំឡេងដែលខ្វះ",
        );
      } else if (failed > 0) {
        toast(
          "error",
          `បានបង្កើតសំឡេង ${done} ប្រយោគ · បរាជ័យ ${failed} ប្រយោគ${skippedNote}`,
          "បង្កើតសំឡេងដែលខ្វះ",
        );
      } else {
        toast(
          "success",
          `បានបង្កើតសំឡេង ${done} ប្រយោគ${skippedNote}`,
          "បង្កើតសំឡេងដែលខ្វះ",
        );
      }
    } finally {
      setBulkGenProgress(null);
    }
  }, [segments, bulkGenProgress, regenId, flushPendingEdits, toast]);

  const runRefineAll = async () => {
    setBulkBusy(true);
    try {
      const count = await useEditorStore.getState().refineAll(bulkMode);
      toast("success", `បាន Refine ${count} ប្រយោគ (រំលងប្រយោគចាក់សោ)`, "AI Refine");
      setRefineAllOpen(false);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Refine ទាំងអស់មិនបានសម្រេច");
    } finally {
      setBulkBusy(false);
    }
  };

  const openGlossary = () => {
    setGlossaryDraft(payload?.glossary?.length ? payload.glossary : [{ term: "", translation: "" }]);
    setGlossaryOpen(true);
  };

  const saveGlossary = async () => {
    setGlossarySaving(true);
    try {
      const cleaned = glossaryDraft.filter((entry) => entry.term.trim() && entry.translation.trim());
      await useEditorStore.getState().saveGlossary(cleaned);
      toast("success", `បានរក្សាទុក ${cleaned.length} ពាក្យ`, "វចនានុក្រម");
      setGlossaryOpen(false);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចរក្សាទុកវចនានុក្រមបានទេ");
    } finally {
      setGlossarySaving(false);
    }
  };

  // ── Reference-layout pipeline snapshot (one store, counts selector) ──
  const pipelineSnapshot = useMemo(
    () =>
      selectPipelineSnapshot({
        project,
        jobState: payload?.job_state,
        counts,
        health,
        settings,
        bulkGenerating: bulkGenProgress !== null,
        exporting,
      }),
    [project, payload?.job_state, counts, health, settings, bulkGenProgress, exporting],
  );
  useEffect(() => {
    setPipelineSnapshot(pipelineSnapshot);
  }, [pipelineSnapshot, setPipelineSnapshot]);

  const appendExportLog = useCallback((line: string) => {
    setExportLog((current) => [...current.slice(-39), line]);
  }, []);

  const runReferenceExport = async () => {
    if (exporting) return;
    setRightTab("export");
    try {
      if (designSaveTimer.current !== null) window.clearTimeout(designSaveTimer.current);
      saveEditorDesign(id, designRef.current);
      designSaveTimer.current = null;
      await flushPendingEdits();
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចរក្សាទុកមុននាំចេញបានទេ");
      return;
    }
    // Fresh copyright check, same rule as the export page: high risk +
    // video export needs explicit acknowledgement in the panel first.
    try {
      const check = await api.copyrightCheck(id);
      setCopyrightCheck(check);
      if (
        check.risk_level === "high" &&
        (exportState.format === "mp4" || exportState.includeSource) &&
        !copyrightAcknowledged
      ) {
        setCopyrightAcknowledged(false);
        setExportStatus("ត្រូវការការបញ្ជាក់ហានិភ័យរក្សាសិទ្ធិ");
        appendExportLog("ហានិភ័យរក្សាសិទ្ធិខ្ពស់ — សូមធីកបញ្ជាក់ក្នុងផ្ទាំងនាំចេញ រួចចុចនាំចេញម្តងទៀត។");
        toast("info", "សូមធីកបញ្ជាក់ថាអ្នកយល់ពីហានិភ័យរក្សាសិទ្ធិ មុនពេលនាំចេញវីដេអូនេះ។");
        return;
      }
    } catch {
      appendExportLog("មិនអាចពិនិត្យរក្សាសិទ្ធិបានទេ — បន្តនាំចេញតាមការត្រួតពិនិត្យរបស់ backend។");
    }
    const design = designRef.current;
    let subtitleRegion: number[] | null = null;
    if (exportState.cover && project?.subtitle_region) {
      try {
        const parsed = JSON.parse(project.subtitle_region) as unknown;
        if (Array.isArray(parsed)) subtitleRegion = parsed.map(Number);
      } catch {
        subtitleRegion = null;
      }
    }
    const options = {
      format: exportState.format,
      auto_fix: exportState.autoFix,
      override_coverage: exportState.exportAnyway,
      burn_subtitles: exportState.burn,
      chinese_subtitles: exportState.chinese,
      quality: exportState.quality,
      original_volume: exportState.volume / 100,
      include_source: exportState.includeSource,
      subtitle_placement: design.captionPosition,
      cover_original: exportState.cover && exportState.burn,
      cover_mode: exportState.coverMode,
      subtitle_region: subtitleRegion,
      caption_font: design.captionFont,
      caption_size: design.captionSize,
      caption_color: design.captionColor,
      logo_data: design.showLogo && design.creatorMode !== "text" ? design.logoData : "",
      creator_credit: design.showLogo && design.creatorMode !== "logo" ? design.credit : "",
      creator_position: design.creatorPosition,
      creator_animation: design.creatorAnimation,
      creator_background: design.creatorBackground,
      creator_background_style: design.creatorBackgroundStyle,
      creator_text_color: design.creatorTextColor,
      creator_opacity: design.creatorOpacity,
      creator_text_size: design.creatorTextSize,
      creator_text_align: design.creatorTextAlign,
      creator_font: design.creatorFont,
      creator_letter_spacing: design.creatorLetterSpacing,
      creator_outline: design.creatorOutline,
      creator_outline_color: design.creatorOutlineColor,
      creator_mode: design.creatorMode,
      creator_logo_size: design.creatorLogoSize,
      creator_logo_shape: design.creatorLogoShape,
      creator_logo_position: design.creatorLogoPosition,
      creator_badge_width: design.creatorBadgeWidth,
      creator_badge_height: design.creatorBadgeHeight,
      creator_x: design.creatorX,
      creator_y: design.creatorY,
      creator_border_enabled: design.creatorBorderEnabled,
      creator_border_style: design.creatorBorderStyle,
      creator_border_color: design.creatorBorderColor,
      creator_border_width: design.creatorBorderWidth,
      creator_animation_speed: design.creatorAnimationSpeed,
      creator_direction: design.creatorDirection,
      creator_tail_length: design.creatorTailLength,
      creator_glow: design.creatorGlow,
      creator_safe_zone: design.creatorSafeZone,
      creator_timing_mode: design.creatorTimingMode,
      creator_start: design.creatorStart,
      creator_end: design.creatorEnd,
      frame_ratio: design.frameRatio,
      video_fit: design.videoFit,
      video_zoom: design.videoZoom,
    };
    exportCancelRef.current = false;
    setExporting(true);
    setExportStatus("កំពុងរៀបចំការនាំចេញ…");
    appendExportLog(`ចាប់ផ្តើមនាំចេញ ${exportState.format === "mp4" ? "MP4" : "Bundle"} · គុណភាព ${exportState.quality}`);
    try {
      const started = await api.startExport(id, options);
      appendExportLog(`ការងារនាំចេញ ${started.job_id} បានចាប់ផ្តើម`);
      const pollStartedAt = Date.now();
      let failures = 0;
      let lastPhase = "";
      while (true) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        if (exportCancelRef.current) {
          setExportStatus("បានបញ្ឈប់ការរង់ចាំ — ការងារ backend នៅតែបន្ត");
          appendExportLog("បានបញ្ឈប់ការរង់ចាំ។ ការងារនាំចេញនៅ backend មិនត្រូវបានបោះបង់ទេ។");
          return;
        }
        if (Date.now() - pollStartedAt > 30 * 60 * 1000) {
          throw new Error("ការនាំចេញយូរពេក (លើស 30 នាទី)។ សូមពិនិត្យ backend រួចសាកម្តងទៀត។");
        }
        let job;
        try {
          job = await api.exportJob(id, started.job_id);
        } catch (err) {
          failures += 1;
          if (failures >= 4) throw err;
          continue;
        }
        failures = 0;
        if (job.phase && job.phase !== lastPhase) {
          lastPhase = job.phase;
          setExportStatus(job.phase);
          appendExportLog(job.phase);
        }
        if (job.status === "failed") throw new Error(job.error || "ការនាំចេញមិនបានសម្រេច");
        if (job.status === "done") {
          if (!job.result) throw new Error("ការនាំចេញបញ្ចប់ដោយគ្មានឯកសារលទ្ធផល");
          const warning = (job.result as { warning?: string }).warning;
          setExportStatus("នាំចេញរួចរាល់");
          appendExportLog(warning || "នាំចេញរួចរាល់។ បើកលទ្ធផលពីប៊ូតុងខាងលើ ឬទំព័រនាំចេញ។");
          toast("success", warning || "បានបង្កើតឯកសារនាំចេញ", "ជោគជ័យ");
          await load(id);
          return;
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "នាំចេញមិនបានសម្រេច";
      setExportStatus(message);
      appendExportLog(`កំហុស៖ ${message}`);
      toast("error", message);
    } finally {
      setExporting(false);
    }
  };

  const handleTtsThenExport = async () => {
    if (counts.missing > 0) {
      await handleBulkGenerateMissing();
    }
    await runReferenceExport();
  };

  const handleStartStages = async () => {
    const stages = [...selectedStages];
    if (!stages.length) {
      toast("info", "សូមជ្រើសដំណាក់កាលយ៉ាងតិចមួយ");
      return;
    }
    if (stages.length > 1 && stages.length < 4) {
      toast(
        "info",
        "CamDub មិនអាចដំណើរការតែដំណាក់កាលមួយផ្នែកបានទេ។ សូមជ្រើសទាំង 4 ឬតែមួយដំណាក់កាល។",
      );
      return;
    }
    setStartBusy(true);
    try {
      if (stages.length === 4) {
        if (project?.status === "processing") {
          toast("info", "គម្រោងកំពុងដំណើរការរួចហើយ");
        } else if (project?.status === "paused") {
          await api.continueProject(id);
          toast("success", "បានបន្តដំណើរការគម្រោង");
          await load(id);
        } else if (
          project?.status === "queued" ||
          project?.status === "failed" ||
          project?.status === "cancelled"
        ) {
          await api.startProject(id, undefined, project.speed_preset || "balanced");
          toast("success", "បានចាប់ផ្តើមគម្រោង");
          await load(id);
        } else if (counts.missing > 0) {
          await handleBulkGenerateMissing();
        } else {
          setRightTab("export");
          toast("info", "គម្រោងរួចរាល់ហើយ — ជ្រើសជម្រើសនាំចេញនៅខាងស្តាំ");
        }
      } else if (stages[0] === "transcribe") {
        await api.retryStage(id, "stt");
        toast("success", "បានស្នើដំណើរការស្តាប់សំឡេងឡើងវិញ");
        await load(id);
      } else if (stages[0] === "translate") {
        await api.retryStage(id, "translate");
        toast("success", "បានស្នើដំណើរការបកប្រែឡើងវិញ");
        await load(id);
      } else if (stages[0] === "tts") {
        await handleBulkGenerateMissing();
      } else {
        await runReferenceExport();
      }
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចចាប់ផ្តើមបានទេ");
    } finally {
      setStartBusy(false);
    }
  };

  const handleStop = async () => {
    if (exporting) {
      exportCancelRef.current = true;
      return;
    }
    if (bulkGenProgress !== null) {
      handleCancelBulkGen();
      toast("info", "នឹងបញ្ឈប់ការបង្កើតសំឡេងបន្ទាប់ពីប្រយោគបច្ចុប្បន្ន");
      return;
    }
    if (
      project?.status === "processing" ||
      project?.status === "paused" ||
      project?.status === "queued"
    ) {
      try {
        await api.cancelProject(id);
        toast("info", "បានបញ្ឈប់គម្រោង");
        await load(id);
      } catch (err) {
        toast("error", err instanceof Error ? err.message : "មិនអាចបញ្ឈប់បានទេ");
      }
    }
  };

  const handleOpenOutput = () => {
    if (project?.export_path || project?.status === "exported") {
      window.open(api.downloadUrl(id, "video"), "_blank", "noopener,noreferrer");
    } else {
      void openExport();
    }
  };

  const downloadLogs = async () => {
    setLogBusy(true);
    try {
      const blob = await api.downloadProjectLogs(id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${id}-logs.txt`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចទាញយក log បានទេ");
    } finally {
      setLogBusy(false);
    }
  };

  const handleSidebar = (action: ReferenceSidebarAction) => {
    setSidebarActive(action);
    switch (action) {
      case "media":
        router.push("/projects");
        break;
      case "transcribe":
      case "translate":
        router.push(`/projects/${id}/processing`);
        break;
      case "prompt":
        openGlossary();
        break;
      case "tts":
        setLeftTabRef("tts");
        break;
      case "export":
        void openExport();
        break;
      case "pool":
      case "monitor":
        setLeftTabRef("all");
        break;
      case "log":
        void downloadLogs();
        break;
    }
  };

  const handleWorkerAction = (worker: ReferenceWorker) => {
    if (worker.action === "settings") router.push("/settings");
    else if (worker.action === "processing") router.push(`/projects/${id}/processing`);
    else {
      void load(id);
      void refreshEngines();
    }
  };

  const handleNextGap = useCallback(() => {
    const candidates = segments
      .filter(
        (segment) =>
          flaggedSegmentIds.has(segment.id) ||
          (!segment.non_dialogue &&
            segment.tts_status !== "ready" &&
            !segment.audio_url),
      )
      .sort((a, b) => a.start - b.start);
    if (!candidates.length) {
      toast("success", "គ្មានប្រយោគដែលមានបញ្ហា ឬខ្វះសំឡេងទៀតទេ");
      return;
    }
    const from = selected?.start ?? videoTimeRef.current;
    const target = candidates.find((segment) => segment.start > from + 0.001) || candidates[0];
    setLeftTabRef("lines");
    selectAndSeek(target.id);
  }, [segments, flaggedSegmentIds, selected, selectAndSeek, toast]);

  const applyHistoryText = useCallback(
    (segmentId: number, text: string) => {
      suppressHistoryRef.current = true;
      handleTextChange(segmentId, text);
      suppressHistoryRef.current = false;
      lastTextEditRef.current = null;
    },
    [handleTextChange],
  );

  const handleUndoText = useCallback(() => {
    const entry = textUndoRef.current[textUndoRef.current.length - 1];
    if (!entry) return;
    textUndoRef.current = textUndoRef.current.slice(0, -1);
    const current = useEditorStore
      .getState()
      .payload?.segments.find((segment) => segment.id === entry.id);
    if (current) {
      textRedoRef.current = [...textRedoRef.current, { id: entry.id, text: current.text_km_final }];
    }
    setHistoryVersion((value) => value + 1);
    select(entry.id);
    setRightTab("inspector");
    applyHistoryText(entry.id, entry.text);
  }, [applyHistoryText, select]);

  const handleRedoText = useCallback(() => {
    const entry = textRedoRef.current[textRedoRef.current.length - 1];
    if (!entry) return;
    textRedoRef.current = textRedoRef.current.slice(0, -1);
    const current = useEditorStore
      .getState()
      .payload?.segments.find((segment) => segment.id === entry.id);
    if (current) {
      textUndoRef.current = [...textUndoRef.current, { id: entry.id, text: current.text_km_final }];
    }
    setHistoryVersion((value) => value + 1);
    select(entry.id);
    setRightTab("inspector");
    applyHistoryText(entry.id, entry.text);
  }, [applyHistoryText, select]);

  const handleToggleIssues = useCallback(() => {
    router.replace(issuesOnly ? `/projects/${id}/editor` : `/projects/${id}/editor?issues=1`);
    setLeftTabRef("lines");
  }, [issuesOnly, router, id]);

  const handleRefreshProject = useCallback(() => {
    void load(id);
    void refreshEngines();
  }, [load, refreshEngines, id]);

  const handleExpandPreview = useCallback(() => {
    const el = previewRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.();
  }, []);

  // Latest state for the keydown listener, so it subscribes once.
  const keyStateRef = useRef({ filteredSegments, selectedId, selected, selectAndSeek, handleRefine });
  keyStateRef.current = { filteredSegments, selectedId, selected, selectAndSeek, handleRefine };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      // Space: play/pause video (skip when focus is on a button/link).
      if (event.key === " ") {
        if (target && ["BUTTON", "A"].includes(target.tagName)) return;
        event.preventDefault();
        setPlaybackCommand({ action: "toggle-play", nonce: Date.now() });
        setIsPlaying((value) => !value);
        return;
      }
      // J / L: seek back / forward 10 seconds.
      if (event.key === "j" || event.key === "J") {
        event.preventDefault();
        setSeek({ time: Math.max(0, videoTimeRef.current - 10), nonce: Date.now() });
        return;
      }
      if (event.key === "l" || event.key === "L") {
        event.preventDefault();
        setSeek({ time: videoTimeRef.current + 10, nonce: Date.now() });
        return;
      }
      // M: mute / unmute the Khmer dub track (page-level track mute).
      if (event.key === "m" || event.key === "M") {
        event.preventDefault();
        useEditorShellStore.getState().setMutedDub(!useEditorShellStore.getState().mutedDub);
        return;
      }
      const { filteredSegments: list, selectedId: currentId, selected: current, selectAndSeek: goTo, handleRefine: refine } = keyStateRef.current;
      if (!list.length) return;
      const index = list.findIndex((segment) => segment.id === currentId);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        const next = list[Math.min(list.length - 1, index + 1)];
        if (next) goTo(next.id);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        const prev = list[Math.max(0, index - 1)];
        if (prev) goTo(prev.id);
      } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && current) {
        event.preventDefault();
        refine(current);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Rules of Hooks: these two callbacks MUST live above the early
  // returns below — hooks called after a conditional return change the
  // hook count between renders and React crashes with "Rendered more
  // hooks than during the previous render" when the project loads.
  // Phase 8 — clear every line filter at once (the filtered-empty state
  // in SegmentList calls this): search text, speaker filter and the
  // ?issues=1 flag, so the full list comes back.
  const handleClearFilters = useCallback(() => {
    setQuery("");
    setSpeakerFilter("all");
    router.replace(`/projects/${id}/editor`);
  }, [setQuery, setSpeakerFilter, router, id]);

  // Phase 8 — mobile tab switch: the Inspector tab needs the Inspector
  // open (it is a workspace column/drawer) and the Timeline tab needs the
  // dock expanded, otherwise the tab would show an empty panel.
  const handleMobileTabChange = useCallback(
    (tab: EditorMobileTab) => {
      setMobileTab(tab);
      if (tab === "inspector") setInspectorOpen(true);
      if (tab === "timeline") shellSetDockCollapsed(false);
    },
    [setMobileTab, shellSetDockCollapsed],
  );

  if (loading && !payload) {
    return (
      <div className="page-enter">
        <div className="skeleton mb-6 h-10 w-72 rounded-xl" />
        <div className="skeleton mb-5 h-28 w-full rounded-3xl" />
        <div className="grid gap-5 xl:grid-cols-[1.6fr_1fr]">
          <div className="space-y-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="skeleton h-24 w-full rounded-2xl" />
            ))}
          </div>
          <div className="skeleton h-[420px] w-full rounded-3xl" />
        </div>
      </div>
    );
  }

  if (error || !payload) {
    return (
      <EmptyState
        icon={TriangleAlert}
        title="មិនអាចបើក Editor"
        description={error || "រកមិនឃើញគម្រោង ឬសំឡេងមិនទាន់រួចរាល់។"}
        action={
          <Link href="/projects" className="btn btn-primary btn-sm">
            <ArrowLeft size={13} /> ត្រឡប់ទៅគម្រោង
          </Link>
        }
      />
    );
  }

  const justSaved = lastSavedAt && now - lastSavedAt < 5000;
  const projectLabel = project?.story_title || project?.title || "Editor";
  const withHours = duration >= 3600;
  const timeLabel = `${formatReferenceTime(videoTime, withHours)} / ${formatReferenceTime(duration, withHours)}`;
  const timelineStatus =
    counts.missing > 0
      ? `TTS មិនទាន់រួចរាល់ · ខ្វះសំឡេង ${counts.missing} ប្រយោគ · ${counts.flagged} ប្រយោគអាចខ្វះ/មានបញ្ហា (សញ្ញាលឿងលើបន្ទាត់ S) · រួចរាល់ ${counts.ready}/${counts.dialogueTotal}`
      : counts.flagged > 0
        ? `សំឡេងរួចរាល់ ${counts.ready}/${counts.dialogueTotal} · នៅសល់ ${counts.flagged} ប្រយោគត្រូវពិនិត្យ (សញ្ញាលឿងលើបន្ទាត់ S)`
        : `រួចរាល់ ${counts.ready}/${counts.dialogueTotal} ប្រយោគ · គ្មានសញ្ញាព្រមាន`;
  const stopDisabled =
    !exporting &&
    bulkGenProgress === null &&
    project?.status !== "processing" &&
    project?.status !== "paused" &&
    project?.status !== "queued";
  void historyVersion;

  return (
    <div ref={shellRootRef} className="editor-shell ref-editor-root">
      <ReferenceTopBar
        projectTitle={projectLabel}
        selectedStages={selectedStages}
        onToggleStage={(stage) =>
          setSelectedStages((current) => {
            const next = new Set(current);
            if (next.has(stage)) next.delete(stage);
            else next.add(stage);
            return next;
          })
        }
        onOpenOutput={handleOpenOutput}
        onPause={() =>
          toast("info", "CamDub មិនមានប៊ូតុងផ្អាក Pipeline ទេ — ប្រើបញ្ឈប់ ឬ Continue លើទំព័រដំណើរការ")
        }
        pauseDisabled
        pauseTitle="ផ្អាក (Pause) — CamDub មិនមាន API ផ្អាក Pipeline ទេ"
        onStop={() => void handleStop()}
        stopDisabled={stopDisabled}
        onStart={() => void handleStartStages()}
        startBusy={startBusy}
        startDisabled={exporting}
        leftExtras={
          <>
            <EditorFileMenu onSave={handleSaveNow} saveBusy={savingCount > 0} />
            <EditorAiMenu
              onVerify={runVerify}
              verifying={verifying}
              onRefineAll={() => setRefineAllOpen(true)}
            />
            <NotificationBell />
            <span className="ref-autosave font-khmer" role="status">
              {savingCount > 0
                ? "កំពុងរក្សាទុក…"
                : justSaved
                  ? "បានរក្សាទុកស្វ័យប្រវត្តិ"
                  : "រក្សាទុកស្វ័យប្រវត្តិ"}
            </span>
          </>
        }
      />

      <div className="ref-mobile-tabs" role="tablist" aria-label="ផ្ទាំង Editor">
        {(
          [
            ["preview", "វីដេអូ"],
            ["lines", "តាមដាន/បន្ទាត់"],
            ["inspector", "នាំចេញ/Inspector"],
            ["timeline", "Timeline"],
          ] as const
        ).map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={mobileTab === tab}
            className={cn("font-khmer", mobileTab === tab && "is-active")}
            onClick={() => handleMobileTabChange(tab)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="ref-editor-main">
        <ReferenceSidebar active={sidebarActive} onAction={handleSidebar} logBusy={logBusy} />

        {/* LEFT — pipeline monitor, with the virtualized lines list behind
            its Lines tab so no editing feature disappears. */}
        <aside
          className="ref-left-panel"
          data-mobile-visible={mobileTab === "lines"}
          aria-label="តាមដាន Pipeline និងបន្ទាត់"
        >
          <ReferenceLeftTabs value={leftTabRef} onChange={setLeftTabRef} total={counts.total} />
          {leftTabRef === "lines" ? (
            <div className="ref-left-body ref-lines-body">
              <EditorLinesToolbar
                query={query}
                onQueryChange={setQuery}
                speakerFilter={speakerFilter}
                onSpeakerFilterChange={setSpeakerFilter}
                speakers={speakers}
                issuesOnly={issuesOnly}
                flaggedCount={counts.flagged}
                onToggleIssuesOnly={handleToggleIssues}
                inspectorOpen={rightTab === "inspector"}
                onToggleInspector={() =>
                  setRightTab((tab) => (tab === "inspector" ? "export" : "inspector"))
                }
              />
              <div
                className="px-3 py-1 text-xs tabular-nums text-white/60"
                title={`លទ្ធផលតម្រង មិនមែនជាចំនួនសរុបទេ។ ${EDITOR_COUNT_OVERLAP_NOTE}`}
              >
                {filteredSegments.length} / {counts.total} ប្រយោគ
                {issuesOnly ? ` · សញ្ញា ${filteredSegments.length}` : ""}
              </div>
              {checkedSegments.length > 0 && (
                <EditorBulkBar
                  selectedCount={checkedSegments.length}
                  lockedCount={checkedLockedCount}
                  busy={bulkBarBusy}
                  onRefine={handleBulkRefine}
                  onRegen={handleBulkRegen}
                  onToggleLock={handleBulkToggleLock}
                  onClear={handleClearChecked}
                />
              )}
              <div className="ref-lines-list">
                <SegmentList
                  segments={filteredSegments}
                  speakers={speakers}
                  selectedId={selectedId}
                  saveStates={saveStates}
                  flags={flags}
                  onSelect={selectAndSeek}
                  onTextChange={handleTextChange}
                  onRefine={handleRefine}
                  onRegen={handleRegen}
                  onToggleLock={handleToggleLock}
                  onSpeakerChange={handleSpeakerChange}
                  checkedIds={checkedIds}
                  onToggleChecked={handleToggleChecked}
                  onToggleCheckedAll={handleToggleCheckedAll}
                  totalCount={segments.length}
                  onClearFilters={handleClearFilters}
                />
              </div>
            </div>
          ) : (
            <div className="ref-left-body">
              <ReferenceMonitor
                snapshot={pipelineSnapshot}
                counts={counts}
                filter={leftTabRef}
                onWorkerAction={handleWorkerAction}
                onGenerateMissing={() => void handleBulkGenerateMissing()}
                bulkGenerating={bulkGenProgress !== null}
                bulkGenDone={bulkGenProgress?.done ?? 0}
                bulkGenTotal={bulkGenProgress?.total ?? 0}
                pipelineControl={
                  <EditorPipelinePopover counts={counts} sourceLangLabel={sourceLangLabel} />
                }
              />
            </div>
          )}
        </aside>

        {/* CENTRE — preview + framing + the one transport. */}
        <main
          className="ref-center-panel"
          data-mobile-visible={mobileTab === "preview" || mobileTab === "timeline"}
          aria-label="មើលវីដេអូជាមុន"
        >
          <div className="ref-preview-head">
            <div className="ref-preview-title">
              <strong className="font-khmer">មើលជាមុន</strong>
              <span title={projectLabel}>{projectLabel}</span>
            </div>
            <button
              type="button"
              className="ref-btn"
              onClick={handleRefreshProject}
              title="ផ្ទុកគម្រោងឡើងវិញ (Refresh)"
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span className="font-khmer">ផ្ទុកឡើងវិញ</span>
            </button>
            <button
              type="button"
              className="ref-btn"
              onClick={handleExpandPreview}
              title="ពង្រីកពេញអេក្រង់ (Expand)"
            >
              <Expand size={14} aria-hidden="true" />
              <span className="font-khmer">ពង្រីក</span>
            </button>
          </div>
          <div ref={previewRef} className="ref-preview-stage">
            <VideoStage
              reference
              videoUrl={project?.video_url}
              backgroundAudioUrl={project?.background_audio_url}
              poster={project?.thumbnail_url}
              segments={segments}
              speakers={speakers}
              selectedId={selectedId}
              seek={seek}
              onSelect={selectAndSeek}
              design={design}
              onDesignChange={updateDesign}
              onTimeUpdate={handleVideoTimeUpdate}
              playbackCommand={playbackCommand}
              mutedDub={effectiveMutedDub}
              mutedBackground={effectiveMutedBackground}
              showCaptions={!effectiveCaptionsHidden}
              hideHeader
              playbackRate={playbackRate}
              dubVolume={dubVolume}
              backgroundVolume={backgroundVolume}
              onRelinkSource={(file) => void handleRelinkSource(file)}
              relinking={relinking}
            />
          </div>
          <div className="ref-framing-bar">
            <EditorPreviewHeader design={design} onDesignChange={updateDesign} />
          </div>
          <div className="ref-transport" role="group" aria-label="បញ្ជាការលេងវីដេអូ">
            <button
              type="button"
              className="ref-play-btn"
              onClick={togglePlay}
              aria-label={isPlaying ? "ផ្អាកវីដេអូ" : "លេងវីដេអូ"}
              title={isPlaying ? "ផ្អាក (Pause)" : "លេង (Play)"}
            >
              {isPlaying ? <Pause size={17} /> : <Play size={17} className="translate-x-[1px]" />}
            </button>
            <button
              type="button"
              className="ref-icon-btn"
              onClick={goToPrevSegment}
              aria-label="ប្រយោគមុន"
              title="ប្រយោគមុន (Previous line)"
            >
              <SkipBack size={15} />
            </button>
            <button
              type="button"
              className="ref-icon-btn"
              onClick={goToNextSegment}
              aria-label="ប្រយោគបន្ទាប់"
              title="ប្រយោគបន្ទាប់ (Next line)"
            >
              <SkipForward size={15} />
            </button>
            <select
              value={playbackRate}
              onChange={(event) => setPlaybackRate(Number(event.target.value))}
              aria-label="ល្បឿនលេង (Playback speed)"
              title="ល្បឿនលេង (Playback speed)"
            >
              {[0.5, 0.75, 1, 1.25, 1.5, 2].map((rate) => (
                <option key={rate} value={rate}>
                  {rate}×
                </option>
              ))}
            </select>
            <input
              className="ref-seek"
              type="range"
              min={0}
              max={Math.max(0, duration)}
              step={0.1}
              value={Math.min(videoTime, duration || 0)}
              onChange={(event) => handleSeek(Number(event.target.value))}
              aria-label="រំកិលវីដេអូ (Seek)"
            />
            <span className="ref-timecode">{timeLabel}</span>
            <span className="ref-transport-audio">
              <button
                type="button"
                className="ref-icon-btn"
                onClick={() => handleToggleMute("dub")}
                aria-pressed={muted.dub}
                aria-label={muted.dub ? "បើកសំឡេងខ្មែរ" : "បិទសំឡេងខ្មែរ"}
                title="សំឡេងខ្មែរ (Khmer dub mute, M)"
              >
                {muted.dub ? <VolumeX size={15} /> : <Volume2 size={15} />}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={Math.round(dubVolume * 100)}
                disabled={muted.dub}
                onChange={(event) => setDubVolume(Number(event.target.value) / 100)}
                aria-label="កម្រិតសំឡេងខ្មែរ (Dub volume)"
                title="កម្រិតសំឡេងខ្មែរ (Dub volume)"
              />
              <button
                type="button"
                className="ref-icon-btn"
                onClick={() => handleToggleMute("background")}
                aria-pressed={muted.background}
                aria-label={muted.background ? "បើកសំឡេងផ្ទៃខាងក្រោយ" : "បិទសំឡេងផ្ទៃខាងក្រោយ"}
                title="សំឡេងផ្ទៃខាងក្រោយ (Background mute)"
              >
                {muted.background ? <VolumeX size={15} /> : <Volume2 size={15} />}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={Math.round(backgroundVolume * 100)}
                disabled={muted.background}
                onChange={(event) => setBackgroundVolume(Number(event.target.value) / 100)}
                aria-label="កម្រិតសំឡេងផ្ទៃខាងក្រោយ (Background volume)"
                title="កម្រិតសំឡេងផ្ទៃខាងក្រោយ (Background volume)"
              />
            </span>
          </div>
        </main>

        {/* RIGHT — export options by default; Inspector and captions /
            branding are tabs so detailed editing stays reachable. */}
        <aside
          className="ref-right-panel"
          data-mobile-visible={mobileTab === "inspector"}
          aria-label="នាំចេញ និងកែប្រយោគ"
        >
          <div className="ref-right-tabs" role="tablist" aria-label="ផ្ទាំងខាងស្តាំ">
            {(
              [
                ["export", "នាំចេញ"],
                ["inspector", "Inspector"],
                ["captions", "អត្ថបទ / Logo"],
              ] as const
            ).map(([tab, label]) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={rightTab === tab}
                className={cn("ref-right-tab font-khmer", rightTab === tab && "is-active")}
                onClick={() => setRightTab(tab)}
              >
                {label}
              </button>
            ))}
            {selected && rightTab === "inspector" && (
              <span className="ml-auto self-center text-xs tabular-nums text-white/60">
                #{selected.idx + 1} · {formatTime(selected.start, true)} –{" "}
                {formatTime(selected.end, true)}
              </span>
            )}
          </div>
          <div className="ref-right-body">
            {rightTab === "export" && (
              <ReferenceExportPanel
                design={design}
                onDesignChange={updateDesign}
                state={exportState}
                onStateChange={(patch) =>
                  setExportState((current) => ({ ...current, ...patch }))
                }
                onExport={() => void runReferenceExport()}
                onStopExport={() => {
                  exportCancelRef.current = true;
                }}
                exporting={exporting}
                exportStatus={exportStatus}
                exportLog={exportLog}
                onOpenCaptions={() => setRightTab("captions")}
                onOpenExportPage={() => void openExport()}
                copyrightCheck={copyrightCheck}
                copyrightAcknowledged={copyrightAcknowledged}
                onCopyrightAcknowledged={setCopyrightAcknowledged}
              />
            )}
            {rightTab === "inspector" && (
              <div className="ref-right-scroll">
                <Inspector
                  segment={selected}
                  speakers={speakers}
                  refineMode={refineMode}
                  onRefineMode={setRefineMode}
                  onRefine={handleRefine}
                  onRefineAllClick={() => setRefineAllOpen(true)}
                  onRegen={handleRegen}
                  onToggleLock={handleToggleLock}
                  onSpeakerChange={handleSpeakerChange}
                  onTextChange={handleTextChange}
                  glossaryCount={payload.glossary.length}
                  onOpenGlossary={openGlossary}
                  projectId={id}
                  onSelectFirst={segments.length > 0 ? () => selectAndSeek(segments[0].id) : undefined}
                />
              </div>
            )}
            {rightTab === "captions" && (
              <div className="ref-right-scroll">
                {/* CaptionBranding already renders CreditOverlayStudio —
                    rendering it again would duplicate the studio. */}
                <CaptionBranding
                  projectId={id}
                  design={design}
                  onChange={updateDesign}
                  onPreviewEffect={handlePreviewEffect}
                />
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* BOTTOM — reference timeline toolbar + V/A/S/A2/FX tracks. */}
      <section className="ref-timeline-region" aria-label="Timeline">
        <ReferenceTimelineToolbar
          fileLabel={projectLabel}
          follow={followTimeline}
          onFollow={setFollowTimeline}
          onRefresh={handleRefreshProject}
          qaPct={pipelineSnapshot.qaPct}
          issuesOnly={issuesOnly}
          onToggleIssues={handleToggleIssues}
          canUndo={textUndoRef.current.length > 0}
          canRedo={textRedoRef.current.length > 0}
          onUndo={handleUndoText}
          onRedo={handleRedoText}
          onPrev={goToPrevSegment}
          onNext={goToNextSegment}
          onNextGap={handleNextGap}
          snap={snapTimeline}
          onSnap={setSnapTimeline}
          syncPreview={syncPreview}
          onSyncPreview={setSyncPreview}
          onEdit={() => setRightTab("inspector")}
          onRegenerate={() => selected && void handleRegen(selected)}
          regenerateDisabled={!selected || selected.locked || regenId !== null}
          onTtsExport={() => void handleTtsThenExport()}
          ttsExportDisabled={exporting || bulkGenProgress !== null}
          frameRatio={design.frameRatio}
          onFrameRatio={(frameRatio) => updateDesign({ frameRatio })}
          zoom={zoom}
          onZoomChange={handleZoomChange}
          onFit={() => {
            handleZoomChange(1);
            handleOverviewScroll(0);
          }}
          timeLabel={timeLabel}
          statusLine={timelineStatus}
        />
        <TimelineOverview
          segments={segments}
          speakers={speakers}
          duration={duration}
          playhead={videoTime}
          view={timelineView}
          onSeek={handleSeek}
          onScrollTo={handleOverviewScroll}
        />
        <div className="ref-timeline-scroll">
          <Timeline
            reference
            segments={segments}
            speakers={speakers}
            selectedId={selectedId}
            selectedSegmentId={selectedId != null ? String(selectedId) : null}
            waveform={project?.waveform}
            flaggedIds={flaggedSegmentIds}
            fxEnabled={
              design.showLogo && Boolean(design.credit.trim() || design.logoData)
            }
            fxLabel={design.credit.trim() || "ស្រទាប់លើ / Logo"}
            follow={followTimeline}
            snap={snapTimeline}
            syncPreview={syncPreview}
            onSelect={selectAndSeek}
            onSelectSegment={handleSelectSegmentId}
            onSeek={handleSeek}
            currentTime={videoTime}
            duration={duration}
            zoom={zoom}
            onZoomChange={handleZoomChange}
            onViewportChange={setTimelineView}
            scrollTo={overviewScroll}
            muted={muted}
            solo={solo}
            onToggleMute={handleToggleMute}
            onToggleSolo={handleToggleSolo}
          />
        </div>
      </section>

      <Modal
        open={refineAllOpen}
        onClose={() => !bulkBusy && setRefineAllOpen(false)}
        title="Refine ទាំងអស់"
        description="ជ្រើសរចនាប័ទ្ម Refine — ប្រយោគដែលចាក់សោនឹងត្រូវរំលង។"
        footer={
          <>
            <button
              onClick={() => setRefineAllOpen(false)}
              className="btn btn-ghost btn-sm"
              disabled={bulkBusy}
            >
              បោះបង់
            </button>
            <button onClick={runRefineAll} className="btn btn-primary btn-sm" disabled={bulkBusy}>
              {bulkBusy ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Sparkles size={13} />
              )}
              <span className="font-khmer">ចាប់ផ្តើម Refine</span>
            </button>
          </>
        }
      >
        <div className="grid gap-2 sm:grid-cols-2">
          {FALLBACK_META.refine_modes.map((mode) => (
            <button
              key={mode.id}
              onClick={() => setBulkMode(mode.id)}
              className={cn(
                "rounded-2xl border p-3.5 text-left transition-all",
                bulkMode === mode.id
                  ? "border-gold-400/35 bg-gold-400/[0.07]"
                  : "border-white/[0.07] bg-white/[0.02] hover:border-white/15"
              )}
            >
              <div className="flex items-center justify-between">
                <span className="font-khmer text-sm font-medium text-white/80">{mode.label}</span>
                <span
                  className={cn(
                    "grid h-4 w-4 place-items-center rounded-full border",
                    bulkMode === mode.id
                      ? "border-gold-400 bg-gold-400 text-black"
                      : "border-white/20"
                  )}
                >
                  {bulkMode === mode.id && <Check size={9} strokeWidth={3} />}
                </span>
              </div>
              <div className="mt-1 text-xs text-white/60">
                {mode.label_en}
              </div>
              <p className="mt-1.5 font-khmer text-xs leading-relaxed text-white/60">
                {mode.desc}
              </p>
            </button>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2 text-xs text-white/60">
          <Lock size={12} className="text-gold-400" />
          <span className="font-khmer">
            {lockedCount} ប្រយោគចាក់សោនឹងមិនត្រូវបានកែប្រែទេ។
          </span>
        </div>
      </Modal>

      <Modal
        open={glossaryOpen}
        onClose={() => !glossarySaving && setGlossaryOpen(false)}
        title="វចនានុក្រមឈ្មោះ"
        description="កំណត់ការបកប្រែឈ្មោះ ឬពាក្យសំខាន់ៗ ដើម្បីឱ្យ AI ប្រើដូចគ្នាទាំងអស់។"
        size="lg"
        footer={
          <>
            <button
              onClick={() => setGlossaryOpen(false)}
              className="btn btn-ghost btn-sm"
              disabled={glossarySaving}
            >
              បោះបង់
            </button>
            <button onClick={saveGlossary} className="btn btn-primary btn-sm" disabled={glossarySaving}>
              {glossarySaving ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Check size={13} />
              )}
              <span className="font-khmer">រក្សាទុក</span>
            </button>
          </>
        }
      >
        <div className="space-y-2">
          <div className="grid grid-cols-[1fr_1fr_auto] gap-2 px-1 text-xs text-white/60">
            <span>ពាក្យដើម (ZH)</span>
            <span>បកប្រែ (KM)</span>
            <span />
          </div>
          {glossaryDraft.map((entry, index) => (
            <div key={index} className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
              <input
                value={entry.term}
                onChange={(event) =>
                  setGlossaryDraft((current) =>
                    current.map((item, i) =>
                      i === index ? { ...item, term: event.target.value } : item
                    )
                  )
                }
                placeholder="公司"
                className="input py-2 text-xs"
              />
              <input
                value={entry.translation}
                onChange={(event) =>
                  setGlossaryDraft((current) =>
                    current.map((item, i) =>
                      i === index ? { ...item, translation: event.target.value } : item
                    )
                  )
                }
                placeholder="ក្រុមហ៊ុន"
                className="input py-2 font-khmer text-xs"
              />
              <button
                onClick={() =>
                  setGlossaryDraft((current) => current.filter((_, i) => i !== index))
                }
                className="btn btn-ghost btn-icon btn-sm text-white/60 hover:text-rose-300"
                aria-label="លុបពាក្យ"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          <button
            onClick={() =>
              setGlossaryDraft((current) => [...current, { term: "", translation: "" }])
            }
            className="btn btn-ghost btn-sm w-full border-dashed"
          >
            <Plus size={13} />
            <span className="font-khmer">បន្ថែមពាក្យ</span>
          </button>
        </div>
      </Modal>
    </div>
  );
}
