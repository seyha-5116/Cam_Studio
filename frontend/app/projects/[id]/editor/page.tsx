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
  ChevronUp,
  CircleHelp,
  Download,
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
import { Logo } from "@/components/Logo";
import { CaptionBranding } from "@/components/editor/CaptionBranding";
import { useToast } from "@/components/ToastProvider";
import {
  EditorFileMenu,
  EditorPipelinePopover,
} from "@/components/editor/EditorTopBar";
import { api } from "@/lib/api";
import { useEditorStore } from "@/stores/useEditorStore";
import { FALLBACK_META } from "@/lib/meta";
import type { GlossaryEntry, Segment } from "@/lib/types";
import { cn, formatTime } from "@/lib/utils";
import { DEFAULT_EDITOR_DESIGN, readEditorDesign, saveEditorDesign, type EditorDesign } from "@/lib/editorDesign";
import { EDITOR_COUNT_OVERLAP_NOTE, selectEditorCounts } from "@/lib/editorCounts";
import {
  EditorActionBar,
  EditorSplitter,
  EditorStatusBar,
  EditorToolsRail,
  EditorTransportBar,
  PanelHeader,
} from "@/components/editor/EditorShell";
import { EditorPreviewHeader } from "@/components/editor/EditorPreviewHeader";
import {
  EditorBulkBar,
  EditorLinesToolbar,
} from "@/components/editor/EditorLinesPanel";
import {
  TimelineOverview,
  type TimelineView,
} from "@/components/editor/TimelineOverview";
import { EditorMobileTabs } from "@/components/editor/EditorPhase8";
import {
  useEditorShellStore,
  type EditorMobileTab,
} from "@/stores/useEditorShellStore";

// Shark-structure layout rebuild (layout ONLY — every handler, state,
// modal and prop below is unchanged from the premium page.tsx this is
// based on). What changed is the arrangement:
//   Top bar: logo + File / Import Folder + project title + play controls
//     + settings/help + EXPORT.
//   Second bar: read-only provider chips (STT faster-whisper, TS Gemini,
//     source language, dub Khmer) + Verify / Refine All.
//   Main row: preview column (VideoStage as-is + real icon rail) +
//     subtitle table (SegmentList) + Inspector as a toggleable drawer.
//   Bottom row: TOOLS panel (real actions only) + voice action bar +
//     Timeline unchanged.
// Deliberately NOT copied from Shark (see CHANGES.md): episode selector
// (no episode model exists), KM/EN toggle (AppShell has none), Add Line /
// Delete / Split (no such API in api.ts), TRANSCRIBE button (CamDub has
// no transcribe-from-editor action), Audio Boost / Remove Vocals /
// Music Bed / Cut Parts (CamDub does not have them).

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

  useEffect(() => {
    setDesign(readEditorDesign(id));
  }, [id]);

  // Mirror the persisted shell sizes onto CSS variables so the grid (and the
  // splitters during a drag) can read them.
  useEffect(() => {
    const el = shellRootRef.current;
    if (!el) return;
    el.style.setProperty("--editor-left-width", `${shellLeftWidth}px`);
    el.style.setProperty("--editor-dock-height", `${shellDockHeight}px`);
  }, [shellLeftWidth, shellDockHeight]);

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
    const segment = segments.find((item) => item.id === segmentId);
    if (segment) setSeek({ time: segment.start, nonce: Date.now() });
  }, [select, segments]);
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
      toast("error", err instanceof Error ? err.message : "មិនអាចផ្ទៀងផ្ទាត់បានទេ");
    } finally {
      setVerifying(false);
    }
  };

  const handleTextChange = useCallback((segmentId: number, text: string) => {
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
  const handleBulkGenerateMissing = useCallback(async () => {
    if (bulkGenProgress !== null || regenId !== null) return;
    const targets = segments.filter(
      (segment) => segment.tts_status !== "ready" && !segment.locked,
    );
    const skippedLocked = segments.filter(
      (segment) => segment.tts_status !== "ready" && segment.locked,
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
    setBulkGenProgress({ done: 0, total: targets.length });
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
        setBulkGenProgress({ done: done + failed, total: targets.length });
      }
      const skippedNote =
        skippedLocked > 0 ? ` · រំលង ${skippedLocked} ប្រយោគចាក់សោ` : "";
      if (failed > 0) {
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

  // Phase 8 — clear every line filter at once (the filtered-empty state
  // in SegmentList calls this): search text, speaker filter and the
  // ?issues=1 flag, so the full list comes back.
  const handleClearFilters = useCallback(() => {
    setQuery("");
    setSpeakerFilter("all");
    router.replace(`/projects/${id}/editor`);
  }, [setQuery, setSpeakerFilter, router, id]);

  // Phase 8 — mobile tab switch: the Inspector tab needs the Inspector
  // open (it lives in the left column) and the Timeline tab needs the
  // dock expanded, otherwise the tab would show an empty panel.
  const handleMobileTabChange = useCallback(
    (tab: EditorMobileTab) => {
      setMobileTab(tab);
      if (tab === "inspector") setInspectorOpen(true);
      if (tab === "timeline") shellSetDockCollapsed(false);
    },
    [setMobileTab, shellSetDockCollapsed],
  );

  const justSaved = lastSavedAt && now - lastSavedAt < 5000;

  return (
    <div ref={shellRootRef} data-mobile-tab={mobileTab} className={cn("editor-shell page-enter", shellDockCollapsed && "editor-shell-dock-collapsed")}>
      {/* ── Top bar (Shark row 1): logo · File menu (Phase 3) · project
          title (read-only — no episode model exists) · Pipeline popover
          (Phase 3) · autosave state · help · EXPORT ─────────── */}
      <header className="editor-area-topbar">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="hidden shrink-0 items-center gap-2 sm:flex" title="CamDub Studio">
            <Logo compact />
            <span className="h-6 w-px bg-white/10" aria-hidden="true" />
          </span>
          <EditorFileMenu onSave={handleSaveNow} saveBusy={savingCount > 0} />
          <span
            className="chip min-w-0 max-w-[10rem] truncate sm:max-w-[14rem]"
            title="CamDub មិនទាន់មានគំរូភាគ (episode) — បង្ហាញចំណងជើងគម្រោង"
          >
            {project?.story_title || project?.title || "Editor"}
          </span>
          <EditorPipelinePopover counts={counts} sourceLangLabel={sourceLangLabel} />
          <span className="hidden shrink-0 items-center gap-1.5 text-xs text-white/60 lg:flex">
            {savingCount > 0 ? (
              <>
                <Loader2 size={11} className="animate-spin text-cyan-300" />
                កំពុងរក្សាទុក…
              </>
            ) : justSaved ? (
              <>
                <Check size={11} className="text-emerald-400" />
                បានរក្សាទុកស្វ័យប្រវត្តិ
              </>
            ) : (
              <>
                <span className="dot text-emerald-400/70" />
                រក្សាទុកស្វ័យប្រវត្តិ
              </>
            )}
          </span>
        </div>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-1">
          <Link
            href="/settings"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-white/60 transition hover:bg-white/[0.06] hover:text-white"
            aria-label="ជំនួយ"
            title="ជំនួយ — CamDub មិនទាន់មានទំព័រជំនួយដាច់ដោយឡែកទេ ដូច្នេះប៊ូតុងនេះបើកទំព័រការកំណត់"
          >
            <CircleHelp size={14} />
          </Link>
          <span className="mx-1 h-5 w-px shrink-0 bg-white/10" aria-hidden="true" />
          <button
            onClick={openExport}
            disabled={preparingExport}
            className="btn btn-primary btn-sm shrink-0 disabled:cursor-wait disabled:opacity-70"
          >
            {preparingExport ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Download size={14} />
            )}
            <span className="font-khmer">{preparingExport ? "កំពុងរក្សាទុក…" : "នាំចេញ"}</span>
            <span className="hidden text-[10px] text-white/60 xl:inline">Export</span>
          </button>
        </div>
      </header>

      {/* Phase 8 — mobile tabs (<1024px): Preview / Lines / Inspector /
          Timeline. display:none above 1024px, so the desktop grid is
          untouched. The tabs switch the real panels via data-mobile-tab
          on the shell root (see the Phase 8 CSS section). */}
      <EditorMobileTabs value={mobileTab} onChange={handleMobileTabChange} total={segments.length} />

      {/* ── Main row (Shark centre): preview column · subtitle table ·
          Inspector drawer ──────────────────────────────────────── */}
      <div className="editor-area-workspace">
        {/* LEFT — video preview (VideoStage reused as-is) + slim icon rail,
            or the Captions/Branding panel on the second tab. */}
        <aside className="editor-panel editor-leftcol">
          <div className="editor-panel-header flex shrink-0 items-center gap-1 border-b border-white/[0.06] px-2 py-2" role="tablist" aria-label="ផ្ទាំងវីដេអូ និងអត្ថបទ">
            <button
              type="button"
              role="tab"
              aria-selected={leftTab === "segments"}
              onClick={() => setLeftTab("segments")}
              className={cn("editor-tab flex flex-1 items-center justify-center", leftTab === "segments" && "editor-tab-active")}
            >
              <span className="font-khmer">វីដេអូ</span> / Video
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={leftTab === "captions"}
              onClick={() => setLeftTab("captions")}
              className={cn("editor-tab flex flex-1 items-center justify-center", leftTab === "captions" && "editor-tab-active")}
            >
              <span className="font-khmer">អត្ថបទ</span> / Captions
            </button>
          </div>
          {leftTab === "segments" ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <EditorPreviewHeader design={design} onDesignChange={updateDesign} />
              <div className="flex min-h-0 flex-1">
                {/* Slim vertical icon rail — every button is a real handler. */}
                <div className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-white/[0.06] py-2">
                  <button
                    onClick={openGlossary}
                    className="grid h-9 w-9 place-items-center rounded-lg text-white/70 transition hover:bg-white/[0.06] hover:text-white"
                    aria-label="វចនានុក្រម"
                    title="វចនានុក្រម"
                  >
                    <BookOpen size={15} />
                  </button>
                  <button
                    onClick={() => setLeftTab("captions")}
                    className="grid h-9 w-9 place-items-center rounded-lg text-white/70 transition hover:bg-white/[0.06] hover:text-white"
                    aria-label="អត្ថបទ និងស្លាកក្រេឌីត"
                    title="អត្ថបទ និងស្លាកក្រេឌីត (Captions)"
                  >
                    <Captions size={15} />
                  </button>
                  <button
                    onClick={() => handleToggleMute("dub")}
                    aria-pressed={muted.dub}
                    className="grid h-9 w-9 place-items-center rounded-lg text-white/70 transition hover:bg-white/[0.06] hover:text-white"
                    aria-label={muted.dub ? "បើកសំឡេងឌូប" : "បិទសំឡេងឌូប"}
                    title={muted.dub ? "បើកសំឡេងឌូប (M)" : "បិទសំឡេងឌូប (M)"}
                  >
                    {muted.dub ? <VolumeX size={15} /> : <Volume2 size={15} />}
                  </button>
                </div>
                <div className="editor-stage-bg min-w-0 flex-1 overflow-y-auto p-3">
                  <VideoStage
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
                  />
                </div>
              </div>
              <EditorTransportBar
                isPlaying={isPlaying}
                onTogglePlay={togglePlay}
                onPrev={goToPrevSegment}
                onNext={goToNextSegment}
                time={videoTime}
                duration={duration}
                mutedDub={muted.dub}
                onToggleMuteDub={() => handleToggleMute("dub")}
                playbackRate={playbackRate}
                onPlaybackRateChange={setPlaybackRate}
                dubVolume={dubVolume}
                onDubVolumeChange={setDubVolume}
                mutedBackground={muted.background}
                onToggleMuteBackground={() => handleToggleMute("background")}
                backgroundVolume={backgroundVolume}
                onBackgroundVolumeChange={setBackgroundVolume}
                hasBackgroundAudio={Boolean(project?.background_audio_url)}
              />
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {/* CaptionBranding already renders CreditOverlayStudio inside its
                  own panel — rendering CreditOverlayStudio a second time here
                  would duplicate the studio (separate undo stacks, same design). */}
              <CaptionBranding projectId={id} design={design} onChange={updateDesign} onPreviewEffect={handlePreviewEffect} />
            </div>
          )}
          {inspectorOpen && (
            <aside className="editor-panel editor-inspector">
            <div className="editor-panel-header flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] px-3 py-2.5">
              <h2 className="text-sm font-semibold text-white/85">Inspector</h2>
              <span className="flex items-center gap-2">
                {selected && (
                  <span className="text-xs tabular-nums text-white/60">
                    #{selected.idx + 1} · {formatTime(selected.start, true)} – {formatTime(selected.end, true)}
                  </span>
                )}
                <button
                  onClick={() => setInspectorOpen(false)}
                  className="grid h-7 w-7 place-items-center rounded-lg text-white/60 transition hover:bg-white/[0.06] hover:text-white"
                  aria-label="បិទ Inspector"
                  title="បិទ Inspector"
                >
                  <X size={14} />
                </button>
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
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
            </aside>
          )}
        </aside>

        <EditorSplitter
          axis="x"
          targetRef={shellRootRef}
          cssVar="--editor-left-width"
          min={400}
          max={560}
          onCommit={(px) => useEditorShellStore.getState().setLeftWidth(px)}
        />

        {/* RIGHT — subtitle table + status line. */}
        <section className="editor-centercol">
          <PanelHeader title="បន្ទាត់ · Lines">
            <span
              className="text-xs tabular-nums text-white/60"
              title={`ចំនួនប្រយោគដែលត្រូវនឹងតម្រង ក្នុងចំណោមប្រយោគសរុប — នេះជាលទ្ធផលតម្រង មិនមែនជាចំនួន P2 ទេ (Filtered / total — a filter result, not a P2 count). ${EDITOR_COUNT_OVERLAP_NOTE}`}
            >
              {filteredSegments.length} / {counts.total} ប្រយោគ
              {issuesOnly ? ` · សញ្ញា ${filteredSegments.length}` : ""}
            </span>
          </PanelHeader>
          <EditorLinesToolbar
            query={query}
            onQueryChange={setQuery}
            speakerFilter={speakerFilter}
            onSpeakerFilterChange={setSpeakerFilter}
            speakers={speakers}
            issuesOnly={issuesOnly}
            flaggedCount={counts.flagged}
            onToggleIssuesOnly={() =>
              router.replace(
                issuesOnly ? `/projects/${id}/editor` : `/projects/${id}/editor?issues=1`
              )
            }
            inspectorOpen={inspectorOpen}
            onToggleInspector={() => setInspectorOpen((value) => !value)}
          />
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
          <div className="editor-lines-list">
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
        </section>

      </div>

      <EditorActionBar
        onGenerate={() => selected && handleRegen(selected)}
        generateDisabled={!selected || selected.locked || regenId !== null || bulkGenProgress !== null}
        generateBusy={regenId === selected?.id}
        generateTitle={
          !selected
            ? "ជ្រើសប្រយោគមួយក្នុងតារាងជាមុនសិន"
            : selected.locked
              ? "ប្រយោគនេះត្រូវបានចាក់សោ — សូមដោះសោជាមុនសិន"
              : `បង្កើតសំឡេងឡើងវិញសម្រាប់ប្រយោគ #${selected.idx + 1}`
        }
        missingCount={counts.missing}
        bulkGenerating={bulkGenProgress !== null}
        bulkGenDone={bulkGenProgress?.done ?? 0}
        bulkGenTotal={bulkGenProgress?.total ?? 0}
        regenBusy={regenId !== null}
        onGenerateMissing={handleBulkGenerateMissing}
        onRecap={runVerify}
        verifying={verifying}
        readyCount={readyCount}
        total={segments.length}
        flaggedCount={flaggedSegmentIds.size}
        issuesOnly={issuesOnly}
        onToggleFixLines={() =>
          router.replace(
            issuesOnly ? `/projects/${id}/editor` : `/projects/${id}/editor?issues=1`
          )
        }
        zoom={zoom}
        onZoomChange={handleZoomChange}
      />

      {/* ── Bottom row (Shark bottom): TOOLS panel · voice action bar ·
          Timeline (unchanged) ─────────────────────────────────── */}
      <section className="editor-area-dock">
        <div className="editor-dock-resize">
          <EditorSplitter
            axis="y"
            targetRef={shellRootRef}
            cssVar="--editor-dock-height"
            min={120}
            max={480}
            onCommit={(px) => useEditorShellStore.getState().setDockHeight(px)}
          />
        </div>
        <PanelHeader title="បន្ទាត់ពេលវេលា · Timeline">
          <button
            type="button"
            onClick={() => shellSetDockCollapsed(!shellDockCollapsed)}
            aria-expanded={!shellDockCollapsed}
            aria-label={shellDockCollapsed ? "បើក Timeline" : "បិទ Timeline"}
            title={shellDockCollapsed ? "បើក Timeline (Expand timeline)" : "បិទ Timeline (Collapse timeline)"}
            className="editor-dock-collapse"
          >
            {shellDockCollapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </PanelHeader>
        <div className="editor-dock-body">
        <EditorToolsRail
          onCaptions={() => setLeftTab("captions")}
          onCredit={() => setLeftTab("captions")}
          onGlossary={openGlossary}
          glossaryCount={payload.glossary.length}
          onVerify={runVerify}
          verifying={verifying}
          onRefineAll={() => setRefineAllOpen(true)}
        />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <TimelineOverview
            segments={segments}
            speakers={speakers}
            duration={duration}
            playhead={videoTime}
            view={timelineView}
            onSeek={handleSeek}
            onScrollTo={handleOverviewScroll}
          />
          <div className="editor-timeline-wrap">
            <Timeline
              segments={segments}
              speakers={speakers}
              selectedId={selectedId}
              selectedSegmentId={selectedId != null ? String(selectedId) : null}
              waveform={project?.waveform}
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
        </div>
        </div>
      </section>

      <EditorStatusBar
        selected={selected}
        readyCount={readyCount}
        total={segments.length}
        needsRetryCount={needsRetryCount}
        flaggedCount={flaggedSegmentIds.size}
        lockedCount={lockedCount}
        refinedCount={refinedCount}
        speakersCount={speakers.length}
        coverage={coverage}
        flagsCount={flags.length}
        verifying={verifying}
        bulkGenerating={bulkGenProgress !== null}
        bulkGenDone={bulkGenProgress?.done ?? 0}
        bulkGenTotal={bulkGenProgress?.total ?? 0}
        projectId={id}
      />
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
