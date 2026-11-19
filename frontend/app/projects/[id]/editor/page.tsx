"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  Download,
  Loader2,
  Lock,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  TriangleAlert,
  Wand2,
} from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { StoryTitleCard } from "@/components/StoryTitleCard";
import { StepRail } from "@/components/StepRail";
import { Modal } from "@/components/Modal";
import { EmptyState } from "@/components/EmptyState";
import { SegmentList } from "@/components/editor/SegmentList";
import { Inspector } from "@/components/editor/Inspector";
import { Timeline } from "@/components/editor/Timeline";
import { VideoStage } from "@/components/editor/VideoStage";
import { CaptionBranding } from "@/components/editor/CaptionBranding";
import { useToast } from "@/components/ToastProvider";
import { api } from "@/lib/api";
import { useEditorStore } from "@/stores/useEditorStore";
import { FALLBACK_META } from "@/lib/meta";
import type { GlossaryEntry, Segment } from "@/lib/types";
import { cn, formatTime } from "@/lib/utils";
import { DEFAULT_EDITOR_DESIGN, readEditorDesign, saveEditorDesign, type EditorDesign } from "@/lib/editorDesign";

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
  const [verifying, setVerifying] = useState(false);
  const issuesOnly = searchParams.get("issues") === "1";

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

  const updateDesign = (patch: Partial<EditorDesign>) => {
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
  };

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
  const lockedCount = segments.filter((segment) => segment.locked).length;
  const refinedCount = segments.filter((segment) => segment.refined).length;
  const project = payload?.project;
  const coverage = project?.coverage ?? 0;
  useEffect(() => {
    if (issuesOnly && filteredSegments.length && !filteredSegments.some((segment) => segment.id === selectedId)) {
      select(filteredSegments[0].id);
    }
  }, [issuesOnly, filteredSegments, selectedId, select]);

  const selectAndSeek = (segmentId: number) => {
    select(segmentId);
    const segment = segments.find((item) => item.id === segmentId);
    if (segment) setSeek({ time: segment.start, nonce: Date.now() });
  };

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

  const handleTextChange = (segmentId: number, text: string) => {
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
  };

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

  const handleRefine = async (segment: Segment) => {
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
  };

  const handleRegen = async (segment: Segment) => {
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
  };

  const handleToggleLock = async (segment: Segment) => {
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
  };

  const handleSpeakerChange = async (segment: Segment, speakerId: string) => {
    try {
      await useEditorStore.getState().persistSegment(segment.id, { speaker_id: speakerId });
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចប្តូរតួអង្គបានទេ");
    }
  };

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

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (!filteredSegments.length) return;
      const index = filteredSegments.findIndex((segment) => segment.id === selectedId);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        const next = filteredSegments[Math.min(filteredSegments.length - 1, index + 1)];
        if (next) selectAndSeek(next.id);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        const prev = filteredSegments[Math.max(0, index - 1)];
        if (prev) selectAndSeek(prev.id);
      } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && selected) {
        event.preventDefault();
        handleRefine(selected);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }); // re-bind with latest state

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

  return (
    <div className="page-enter">
      <StepRail active={3} />

      <PageHeader
        eyebrow="កែសម្រួល"
        title={project?.story_title || project?.title || "Editor"}
        description="កែអត្ថបទខ្មែរ Refine តាមរចនាប័ទ្ម និងបង្កើតសំឡេងឡើងវិញតាមប្រយោគ — ដោយស្វ័យប្រវត្តិរក្សាទុក។"
        actions={
          <>
            <Link href={`/projects/${id}/casting`} className="btn btn-ghost btn-sm">
              <ArrowLeft size={13} />
              <span className="font-khmer">សំឡេងតួអង្គ</span>
            </Link>
            <button onClick={openGlossary} className="btn btn-ghost btn-sm">
              <BookOpen size={13} />
              <span className="font-khmer">វចនានុក្រម</span>
            </button>
            <button onClick={runVerify} disabled={verifying} className="btn btn-ghost btn-sm">
              {verifying ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={13} />}
              <span className="font-khmer">ផ្ទៀងផ្ទាត់</span>
            </button>
            <button
              onClick={openExport}
              disabled={preparingExport}
              className="btn btn-primary btn-sm disabled:cursor-wait disabled:opacity-70"
            >
              {preparingExport ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Download size={14} />
              )}
              <span className="font-khmer">{preparingExport ? "កំពុងរក្សាទុក…" : "នាំចេញ"}</span>
            </button>
          </>
        }
      />

      {payload?.project && <StoryTitleCard project={payload.project} />}

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <span className="chip chip-jade">{segments.length} ប្រយោគ</span>
        <span className="chip">{speakers.length} តួអង្គ</span>
        <span className="chip chip-aqua">
          <Check size={10} /> {refinedCount} កែរួច
        </span>
        {lockedCount > 0 && (
          <span className="chip chip-gold">
            <Lock size={10} /> {lockedCount} ចាក់សោ
          </span>
        )}
        <span className="ml-auto flex items-center gap-1.5 text-[11.5px] text-white/30">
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

      <CaptionBranding projectId={id} design={design} onChange={updateDesign} />

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.65fr)_minmax(320px,0.72fr)] 2xl:gap-5">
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
        />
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
        />
      </div>

      <div className="mt-4">
        <Timeline
          segments={segments}
          speakers={speakers}
          selectedId={selectedId}
          waveform={project?.waveform}
          onSelect={selectAndSeek}
          onSeek={(time) => setSeek({ time, nonce: Date.now() })}
        />
      </div>

      {(coverage < 1 || flags.length > 0) && segments.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-2xl border border-amber-400/20 bg-amber-400/[0.05] px-4 py-2.5 text-[12px] text-amber-100/80">
          <TriangleAlert size={14} />
          <span className="font-khmer">
            គុណភាពបកប្រែ {(coverage * 100).toFixed(1)}% · សញ្ញាត្រូវពិនិត្យ {flags.length}
          </span>
          <Link href={`/projects/${id}/export`} className="ml-auto font-khmer underline-offset-4 hover:underline">
            មើលរបាយការណ៍
          </Link>
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1 sm:max-w-xs">
          <Search
            size={13}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/30"
          />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="ស្វែងរកអត្ថបទ…"
            className="input py-2 pl-8 text-[12px]"
          />
        </div>
        <select
          value={speakerFilter}
          onChange={(event) => setSpeakerFilter(event.target.value)}
          className="select w-auto min-w-[150px] py-2 text-[12px]"
        >
          <option value="all">តួអង្គទាំងអស់</option>
          {speakers.map((speaker) => (
            <option key={speaker.id} value={speaker.id}>
              {speaker.label}
            </option>
          ))}
        </select>
        <span className="chip text-[11.5px]">
          {issuesOnly ? `សញ្ញា ${filteredSegments.length}` : `${filteredSegments.length} / ${segments.length}`}
        </span>
        {issuesOnly && (
          <button onClick={() => router.replace(`/projects/${id}/editor`)} className="btn btn-soft btn-sm">
            បង្ហាញទាំងអស់
          </button>
        )}
        <button onClick={() => setRefineAllOpen(true)} className="btn btn-soft btn-sm ml-auto">
          <Wand2 size={13} />
          <span className="font-khmer">Refine ទាំងអស់</span>
        </button>
      </div>

      <div className="mt-4">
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
        />
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.02] px-4 py-3">
        <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-white/30">
          <span className="kbd">↑</span>
          <span className="kbd">↓</span>
          <span className="font-khmer">ជ្រើសប្រយោគ</span>
          <span className="kbd">Ctrl</span>
          <span className="kbd">↵</span>
          <span className="font-khmer">Refine</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11.5px] text-white/30">
            {formatTime(project?.duration || 0)} · {segments.length} segments
          </span>
          <button
            onClick={openExport}
            disabled={preparingExport}
            className="btn btn-primary btn-sm disabled:cursor-wait disabled:opacity-70"
          >
            <span className="font-khmer">{preparingExport ? "កំពុងរក្សាទុក…" : "បន្តទៅនាំចេញ"}</span>
            {preparingExport ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <ArrowRight size={13} />
            )}
          </button>
        </div>
      </div>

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
                <span className="font-khmer text-[12px] font-medium text-white/80">{mode.label}</span>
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
              <div className="mt-1 text-[11px] text-white/35">
                {mode.label_en}
              </div>
              <p className="mt-1.5 font-khmer text-[12px] leading-relaxed text-white/35">
                {mode.desc}
              </p>
            </button>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2 text-[12px] text-white/35">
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
          <div className="grid grid-cols-[1fr_1fr_auto] gap-2 px-1 text-[11px] text-white/35">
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
                className="input py-2 text-[12px]"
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
                className="input py-2 font-khmer text-[12px]"
              />
              <button
                onClick={() =>
                  setGlossaryDraft((current) => current.filter((_, i) => i !== index))
                }
                className="btn btn-ghost btn-icon btn-sm text-white/35 hover:text-rose-300"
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
