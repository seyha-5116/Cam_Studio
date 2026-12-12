"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  AudioLines,
  Check,
  Download,
  FileText,
  Film,
  FolderArchive,
  HardDriveDownload,
  Info,
  Loader2,
  Package,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Subtitles,
  TriangleAlert,
} from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { CopyrightRiskCheck } from "@/components/CopyrightRiskCheck";
import { StepRail } from "@/components/StepRail";
import { EmptyState } from "@/components/EmptyState";
import { SaveToComputer } from "@/components/SaveToComputer";
import { useToast } from "@/components/ToastProvider";
import { api, assetUrl } from "@/lib/api";
import type { CopyrightCheck, ExportResult, Health, ProjectPayload } from "@/lib/types";
import { cn, formatBytes, formatTime } from "@/lib/utils";
import { readEditorDesign, saveEditorDesign } from "@/lib/editorDesign";

const QUALITY = [
  { id: "original", label: "ដើម", desc: "លឿន • គុណភាពដើម" },
  { id: "720p", label: "720p", desc: "ស្រាល" },
  { id: "1080p", label: "1080p", desc: "Full HD" },
];

const KIND_ICON: Record<string, React.ElementType> = {
  bundle: FolderArchive,
  video: Film,
  subtitle: FileText,
};

// F4: the export-job poll used to run forever on a stuck job. It now
// stops after 30 minutes with a Khmer "taking too long" toast, and the
// user can cancel it from the progress area below.
const EXPORT_TIMEOUT_MS = 30 * 60 * 1000;
const EXPORT_CANCELLED = "EXPORT_CANCELLED";
const EXPORT_TIMEOUT = "EXPORT_TIMEOUT";

// Auto-fix report returned by the backend export job: what was found,
// what the AI fixed on its own, and what still needs the user.
type AutofixReport = {
  problems: string[];
  fixed: string[];
  still_missing: string[];
  attempts?: number;
  audio?: {
    generated?: number;
    still_missing?: number;
    // Exact TTS failure reason in Khmer (quota / network / timeout /
    // voice rejected), plus per-kind failure counts — so the panel can
    // tell the user WHY the voice is still missing instead of only
    // repeating the missing count.
    error?: string | null;
    failures?: Record<string, number>;
  } | null;
  repair?: { reviewed?: number; changed?: number; remaining?: number } | null;
  timestamps_fixed?: number;
};

// Per-line result of one AI repair run: which lines were fixed, which the
// AI passed, and which still need a human (with the exact reason) — so the
// user sees WHY lines remain instead of only a count that never changes.
type RepairNeed = {
  idx: number;
  segment_id?: number;
  kinds?: string[];
  reason?: string;
};

type RepairDetails = {
  fixed?: Array<{ idx: number }>;
  passed?: number[];
  needs_human?: RepairNeed[];
  skipped?: number;
};

const TRANSLATION_FLAG_KINDS = new Set([
  "missing_translation",
  "foreign_script",
  "meaning",
  "numbers",
  "glossary",
]);

const FLAG_KIND_LABELS: Record<string, string> = {
  missing_translation: "គ្មានអត្ថបទខ្មែរ",
  foreign_script: "អក្សរភាសាផ្សេង",
  meaning: "អត្ថន័យ",
  numbers: "លេខ",
  glossary: "វាក្យសព្ទ",
};

export default function ExportPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = params?.id as string;
  const { toast } = useToast();

  const [payload, setPayload] = useState<ProjectPayload | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [loading, setLoading] = useState(true);
  const [format, setFormat] = useState<"bundle" | "mp4">("bundle");
  const [chinese, setChinese] = useState(false);
  const [burn, setBurn] = useState(false);
  const [includeSource, setIncludeSource] = useState(false);
  const [quality, setQuality] = useState("original");
  const [placement, setPlacement] = useState<"bottom" | "top">("bottom");
  const [cover, setCover] = useState(false);
  const [coverMode, setCoverMode] = useState<"blur" | "solid">("blur");
  const [region, setRegion] = useState<[number, number, number, number] | null>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [volume, setVolume] = useState(12);
  const [exporting, setExporting] = useState(false);
  const [exportPhase, setExportPhase] = useState("");
  // F5: real elapsed time for the export progress area (no fake bar).
  const [exportElapsed, setExportElapsed] = useState(0);
  const exportStartedAtRef = useRef(0);
  // F4: cancel flag checked by the polling loop.
  const cancelExportRef = useRef(false);
  const [autoFix, setAutoFix] = useState(true);
  const [exportAnyway, setExportAnyway] = useState(false);
  const [autofixReport, setAutofixReport] = useState<AutofixReport | null>(null);
  const [checkingReady, setCheckingReady] = useState(false);
  const [repairingIssues, setRepairingIssues] = useState(false);
  const [repairResult, setRepairResult] = useState<RepairDetails | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [coverage, setCoverage] = useState<{
    coverage: number;
    missing: number;
    total: number;
    blocking: boolean;
    translation_issues: number;
    voice_missing?: number;
    missing_voice?: number;
    source_missing?: boolean;
    source_present?: boolean;
    background_present?: boolean;
    voice_present?: number;
    voice_total?: number;
    flags?: Array<{ segment_id: number; kind: string; reason?: string }>;
  } | null>(null);
  const [regeneratingVoice, setRegeneratingVoice] = useState(false);
  const [relinking, setRelinking] = useState(false);
  const [deleteAfterDownload, setDeleteAfterDownload] = useState(true);
  // Phase 1 — Copyright Risk Check: loaded on page load and on every
  // readiness check. Never auto-ticked, never hard-blocks export.
  const [copyrightCheck, setCopyrightCheck] = useState<CopyrightCheck | null>(null);
  const [copyrightLoading, setCopyrightLoading] = useState(false);
  const [copyrightError, setCopyrightError] = useState<string | null>(null);
  const [copyrightAcknowledged, setCopyrightAcknowledged] = useState(false);

  // The API client formats a bare HTTP failure as "មានបញ្ហា (500)" and drops
  // the server's message. Read the server's Khmer `detail` back out of the
  // thrown error (the client attaches the parsed response body as `details`)
  // so the toast shows the real reason instead of just "(500)".
  const serverErrorText = (err: unknown, fallback: string) => {
    const withDetails = err as { details?: { detail?: unknown }; detail?: unknown } | null;
    const detail = withDetails?.details?.detail ?? withDetails?.detail;
    if (typeof detail === "string" && detail.trim()) return detail;
    const message = err instanceof Error ? err.message : "";
    if (/^មានបញ្ហា \(\d{3}\)$/.test(message.trim())) {
      return `${fallback} សូមមើល log ក្នុង backend terminal ដើម្បីដឹងមូលហេតុពិតប្រាកដ។`;
    }
    return message || fallback;
  };

  // Remaining flagged lines with their exact reasons, from the latest
  // coverage check — so the export page shows WHICH lines and WHAT is
  // wrong with them instead of only "4 remaining".
  const remainingLines = useMemo(() => {
    const flagList =
      (coverage as unknown as { flags?: Array<{ segment_id: number; kind: string; reason?: string }> } | null)?.flags ?? [];
    if (!flagList.length) return [];
    const segmentsList = (payload?.segments ?? []) as Array<{ id: number; idx?: number }>;
    const byId = new Map(segmentsList.map((s) => [s.id, s]));
    const grouped = new Map<number, { kinds: string[]; reason: string }>();
    for (const flag of flagList) {
      if (!TRANSLATION_FLAG_KINDS.has(flag.kind)) continue;
      const entry = grouped.get(flag.segment_id) ?? { kinds: [], reason: "" };
      if (!entry.kinds.includes(flag.kind)) entry.kinds.push(flag.kind);
      if (!entry.reason && flag.reason) entry.reason = flag.reason;
      grouped.set(flag.segment_id, entry);
    }
    return [...grouped.entries()]
      .map(([segmentId, entry]) => ({
        segmentId,
        idx: byId.get(segmentId)?.idx ?? 0,
        kinds: entry.kinds,
        reason: entry.reason,
      }))
      .sort((a, b) => a.idx - b.idx);
  }, [coverage, payload]);

  useEffect(() => {
    let alive = true;
    Promise.all([
      api.getProject(id),
      api.health().catch(() => null),
      api.coverage(id).catch(() => null),
      api.settings().catch(() => null),
      api.copyrightCheck(id).catch(() => null),
    ])
      .then(([data, healthData, coverageData, settingsData, copyrightData]) => {
        if (!alive) return;
        setPayload(data);
        setCopyrightCheck(copyrightData);
        setPlacement(readEditorDesign(id).captionPosition);
        setHealth(healthData);
        setCoverage(coverageData);
        if (settingsData) setDeleteAfterDownload(Boolean(settingsData.settings.delete_after_download));
        if (data.project.hard_subtitles) {
          setCover(true);
          setCoverMode("blur");
        }
        if (data.project.subtitle_region) {
          setCover(true);
          try {
            const parsed = JSON.parse(data.project.subtitle_region);
            if (Array.isArray(parsed) && parsed.length === 4) {
              const values = parsed.map(Number);
              if (values.every((value) => value >= 0 && value <= 1)) {
                setRegion(values as [number, number, number, number]);
              }
            }
          } catch {
            /* keep default region */
          }
        }
        if (healthData && !healthData.ffmpeg) setFormat("bundle");
      })
      .catch((err) => {
        if (alive) toast("error", serverErrorText(err, "រកមិនឃើញគម្រោង"));
      })
      .finally(() => alive && setLoading(false));

    return () => {
      alive = false;
    };
  }, [id, toast]);

  const stats = useMemo(() => {
    if (!payload) return null;
    return {
      segments: payload.segments.length,
      refined: payload.segments.filter((segment) => segment.refined).length,
      speakers: payload.speakers.length,
      duration: payload.project.duration,
    };
  }, [payload]);

  const missingAudioCount = useMemo(() => {
    const fromSegments =
      payload?.segments.filter(
        (segment) =>
          !segment.non_dialogue &&
          Boolean(segment.text_km_final?.trim()) &&
          !segment.audio_url
      ).length ?? 0;
    // v3.0: the backend's on-disk voice check wins when present — a line
    // can have audio_url in the DB while its file was deleted.
    const fromCoverage = coverage?.voice_missing ?? coverage?.missing_voice ?? 0;
    return Math.max(fromSegments, fromCoverage);
  }, [payload, coverage]);

  const regenerateMissingVoice = async () => {
    if (!id || regeneratingVoice) return;
    setRegeneratingVoice(true);
    try {
      const result = await api.regenerateMissingVoice(id);
      // v3.0 backend recover-voice runs in background; poll until done/paused.
      let status = result.status;
      for (let i = 0; i < 720 && status === "running"; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        const st = await api.recoverVoiceStatus(id).catch(() => null);
        if (!st) break;
        status = st.status;
        if (status === "paused" || status === "failed") {
          toast("info", st.error_km || "ការបង្កើតសំឡេងបានផ្អាក — ចុចប៊ូតុងនេះម្តងទៀតដើម្បីបន្ត។", "បង្កើតសំឡេងដែលខ្វះ");
          break;
        }
      }
      const [current, latest] = await Promise.all([api.coverage(id), api.getProject(id)]);
      setCoverage(current);
      setPayload(latest);
      toast(
        "success",
        status === "running"
          ? "កំពុងបង្កើតសំឡេងដែលខ្វះនៅខាងក្រោយ — ទំព័រនេះនឹងធ្វើបច្ចុប្បន្នភាពដោយខ្លួនឯង។"
          : `បានបង្កើតសំឡេងដែលខ្វះរួចរាល់${typeof result.generated === "number" ? ` (${result.generated} ប្រយោគ)` : ""}។`,
        "បង្កើតសំឡេងដែលខ្វះ",
      );
    } catch (err) {
      toast("error", serverErrorText(err, "បង្កើតសំឡេងដែលខ្វះមិនបានសម្រេច"), "បង្កើតសំឡេងដែលខ្វះ", {
        action: { label: "ព្យាយាមម្តងទៀត (Retry)", onClick: () => void regenerateMissingVoice() },
      });
    } finally {
      setRegeneratingVoice(false);
    }
  };

  const relinkSource = async (file: File) => {
    if (!id || relinking) return;
    setRelinking(true);
    try {
      await api.relinkSource(id, file);
      const [current, latest] = await Promise.all([api.coverage(id), api.getProject(id)]);
      setCoverage(current);
      setPayload(latest);
      toast("success", "បានភ្ជាប់វីដេអូដើមមកវិញហើយ។", "ភ្ជាប់វីដេអូឡើងវិញ");
    } catch (err) {
      toast("error", serverErrorText(err, "ភ្ជាប់វីដេអូឡើងវិញមិនបានសម្រេច"), "ភ្ជាប់វីដេអូឡើងវិញ", {
        action: { label: "ព្យាយាមម្តងទៀត (Retry)", onClick: () => void relinkSource(file) },
      });
    } finally {
      setRelinking(false);
    }
  };

  // F6: keep refreshing while the tab is visible until the missing-audio
  // count hits 0 (that stops this effect), with backoff 5s → 10s → 20s →
  // 30s cap. The old loop stopped after 12 attempts (~60s), so if TTS
  // finished later the warning stayed stale.
  useEffect(() => {
    if (!id || missingAudioCount === 0) return;
    let alive = true;
    let delay = 5000;
    let timer: number | undefined;
    const fetchLatest = async () => {
      try {
        const latest = await api.getProject(id);
        if (alive) setPayload(latest);
      } catch {
        // Keep the current warning visible if the backend is temporarily unavailable.
      }
    };
    const schedule = () => {
      timer = window.setTimeout(async () => {
        await fetchLatest();
        if (!alive) return;
        delay = Math.min(30000, delay * 2);
        schedule();
      }, delay);
    };
    schedule();
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void fetchLatest();
    };
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [id, missingAudioCount]);

  // F5: tick the real elapsed time while an export is running.
  useEffect(() => {
    if (!exporting) return;
    const timer = window.setInterval(() => {
      setExportElapsed(Math.floor((Date.now() - exportStartedAtRef.current) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [exporting]);

  const regionBox = region || ([0.05, 0.82, 0.9, 0.12] as const);

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect) return;
    const box = region || ([0.05, 0.82, 0.9, 0.12] as [number, number, number, number]);
    dragRef.current = {
      dx: event.clientX - (rect.left + box[0] * rect.width),
      dy: event.clientY - (rect.top + box[1] * rect.height),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect) return;
    const box = region || ([0.05, 0.82, 0.9, 0.12] as [number, number, number, number]);
    const x = Math.min(
      Math.max(0, (event.clientX - rect.left - dragRef.current.dx) / rect.width),
      1 - box[2]
    );
    const y = Math.min(
      Math.max(0, (event.clientY - rect.top - dragRef.current.dy) / rect.height),
      1 - box[3]
    );
    setRegion([x, y, box[2], box[3]]);
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  const loadCopyrightCheck = async () => {
    if (!id) return;
    setCopyrightLoading(true);
    setCopyrightError(null);
    try {
      const result = await api.copyrightCheck(id);
      setCopyrightCheck(result);
      // A fresh assessment always needs a fresh acknowledgement.
      setCopyrightAcknowledged(false);
    } catch (err) {
      setCopyrightError(serverErrorText(err, "ពិនិត្យហានិភ័យរក្សាសិទ្ធិមិនបានសម្រេច"));
    } finally {
      setCopyrightLoading(false);
    }
  };

  // High risk + a video export (MP4, or a bundle that includes the
  // original video) needs the user's explicit acknowledgement first.
  // A subtitles-only bundle (SRT/VTT + Khmer audio, no original video)
  // does not need it. Export is never hard-blocked by this check.
  const needsCopyrightAck = Boolean(
    copyrightCheck?.risk_level === "high" && (format === "mp4" || includeSource)
  );
  const copyrightBlocked = needsCopyrightAck && !copyrightAcknowledged;

  const checkExportReadiness = async () => {
    if (!id || checkingReady) return;
    setCheckingReady(true);
    try {
      const current = await api.coverage(id);
      setCoverage(current);
      await loadCopyrightCheck();
      if (current.blocking) {
        toast("info", `នៅសល់ ${current.translation_issues} ប្រយោគត្រូវពិនិត្យ`, "ការនាំចេញមិនទាន់រួចរាល់");
      } else {
        toast("success", "អត្ថបទបានឆ្លងកាត់ការត្រួតពិនិត្យរួចរាល់", "អាចនាំចេញបាន");
      }
    } catch (err) {
      toast("error", serverErrorText(err, "ពិនិត្យការត្រៀមនាំចេញមិនបានសម្រេច"));
    } finally {
      setCheckingReady(false);
    }
  };

  const repairTranslationIssues = async (segmentIds?: number[]) => {
    if (!id || repairingIssues) return;
    setRepairingIssues(true);
    try {
      const result = await api.repairTranslationIssues(id, segmentIds);
      // Per-line results (fixed / passed / still needs a human with the
      // reason) — read defensively because lib/types does not declare it yet.
      const details = (result as unknown as { details?: RepairDetails }).details;
      if (details) setRepairResult(details);
      else if (result.fixed_line_numbers || result.fixed_lines || result.needs_human) {
        setRepairResult({
          fixed: (result.fixed_line_numbers ?? result.fixed_lines ?? []).map((idx) => ({ idx })),
          needs_human: result.needs_human ?? [],
        });
      }
      if (result.failed_segment_ids?.length) {
        toast(
          "info",
          `មាន ${result.failed_segment_ids.length} ប្រយោគដែល AI ឆ្លើយមិនបាន — ចុច Retry ដើម្បីពិនិត្យតែប្រយោគទាំងនោះឡើងវិញ។`,
          "AI ពិនិត្យមិនទាន់ចប់",
          {
            action: {
              label: "Retry តែដែលបរាជ័យ",
              onClick: () => void repairTranslationIssues(result.failed_segment_ids),
            },
          }
        );
      }
      const [current, latest] = await Promise.all([
        api.coverage(id),
        api.getProject(id),
      ]);
      setCoverage(current);
      setPayload(latest);
      if (result.reprocess_started) {
        toast(
          "success",
          `បានកែ ${result.changed} ប្រយោគ។ កំពុងបង្កើតសំឡេង និងវីដេអូឡើងវិញ។`,
          "ការជួសជុលបានចាប់ផ្ដើម"
        );
        router.push(`/projects/${id}/processing`);
      } else if (current.translation_issues === 0) {
        toast(
          "success",
          `បានពិនិត្យ ${result.reviewed} ប្រយោគ។ អត្ថបទដែលបានបញ្ជាក់អាចនាំចេញបាន។`,
          "ការត្រួតពិនិត្យរួចរាល់"
        );
      } else {
        toast(
          "info",
          `បានពិនិត្យ ${result.reviewed} ប្រយោគ។ នៅសល់ ${current.translation_issues} ប្រយោគដែលត្រូវកែដោយដៃ ឬពិនិត្យម្ដងទៀត។`,
          "នៅមានប្រយោគត្រូវពិនិត្យ"
        );
      }
      const reprocessError = (result as { reprocess_error?: string }).reprocess_error;
      if (reprocessError) {
        toast("info", reprocessError, "ត្រូវការ Resume");
      }
    } catch (err) {
      toast("error", serverErrorText(err, "ការជួសជុលប្រយោគមិនបានសម្រេច"), "ពិនិត្យ AI បរាជ័យ", {
        action: { label: "ព្យាយាមម្តងទៀត (Retry)", onClick: () => void repairTranslationIssues() },
      });
    } finally {
      setRepairingIssues(false);
    }
  };

  const cancelExport = () => {
    // F4: stops the polling loop at the next check (the backend job is
    // left alone — it finishes on its own; this only stops waiting).
    cancelExportRef.current = true;
  };

  const runExport = async () => {
    if (!payload) return;
    if (copyrightBlocked) {
      toast(
        "info",
        "សូមធីកបញ្ជាក់ថាអ្នកយល់ពីហានិភ័យរក្សាសិទ្ធិ មុនពេលនាំចេញវីដេអូនេះ។",
        "ត្រូវការការបញ្ជាក់"
      );
      return;
    }
    const design = readEditorDesign(id);
    cancelExportRef.current = false;
    exportStartedAtRef.current = Date.now();
    setExportElapsed(0);
    setExporting(true);
    setExportPhase("កំពុងរៀបចំការនាំចេញ");
    setResult(null);
    setAutofixReport(null);
    try {
      const options = {
        format,
        auto_fix: autoFix,
        // Export even when flagged translation lines remain (the coverage
        // gate otherwise blocks the export forever for lines the AI
        // reviewed and left for manual review). Only sent when the user
        // ticks the "នាំចេញទោះបីជាមានសញ្ញា" toggle below.
        override_coverage: exportAnyway,
        burn_subtitles: burn,
        chinese_subtitles: chinese,
        quality,
        original_volume: volume / 100,
        include_source: includeSource,
        subtitle_placement: design.captionPosition || placement,
        cover_original: cover && burn,
        cover_mode: coverMode,
        subtitle_region: cover && region ? region : null,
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
      const started = await api.startExport(payload.project.id, options);
      const pollStartedAt = Date.now();
      let data: ExportResult | null = null;
      let failures = 0;
      while (!data) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        // F4: user cancel, then overall timeout (30 minutes).
        if (cancelExportRef.current) throw new Error(EXPORT_CANCELLED);
        if (Date.now() - pollStartedAt > EXPORT_TIMEOUT_MS) {
          throw new Error(EXPORT_TIMEOUT);
        }
        let job;
        try {
          job = await api.exportJob(payload.project.id, started.job_id);
        } catch (err) {
          failures += 1;
          if (failures >= 4) throw err;
          continue;
        }
        failures = 0;
        if (job.phase) setExportPhase(job.phase);
        // The job carries the live auto-fix report (problems found, what
        // was fixed, what still needs the user). The field is read
        // defensively because lib/types does not declare it yet.
        const jobAutofix = (job as unknown as { autofix?: AutofixReport | null }).autofix;
        if (jobAutofix) setAutofixReport(jobAutofix);
        if (job.status === "failed") throw new Error(job.error || "ការនាំចេញមិនបានសម្រេច");
        if (job.status === "done") {
          if (!job.result) throw new Error("ការនាំចេញបញ្ចប់ដោយគ្មានឯកសារលទ្ធផល");
          data = job.result;
          const doneAutofix = (data as unknown as { autofix?: AutofixReport | null }).autofix;
          if (doneAutofix) setAutofixReport(doneAutofix);
        }
      }
      setResult(data);
      if (data.warning) toast("info", data.warning, "នាំចេញបានជោគជ័យ");
      else toast("success", "បានបង្កើតឯកសារនាំចេញ", "ជោគជ័យ");
    } catch (err) {
      if (err instanceof Error && err.message === EXPORT_CANCELLED) {
        toast("info", "បានបោះបង់ការនាំចេញ", "បានបោះបង់");
      } else if (err instanceof Error && err.message === EXPORT_TIMEOUT) {
        toast(
          "error",
          "ការនាំចេញចំណាយពេលយូរពេក (លើស 30 នាទី) ហើយត្រូវបានបញ្ឈប់។ សូមពិនិត្យ backend terminal រួចសាកម្តងទៀត។",
          "នាំចេញយូរពេក"
        );
      } else {
        toast("error", serverErrorText(err, "នាំចេញមិនបានសម្រេច"));
      }
    } finally {
      setExporting(false);
      setExportPhase("");
    }
  };

  if (loading) {
    return (
      <div className="page-enter">
        <div className="skeleton mb-6 h-10 w-72 rounded-xl" />
        <div className="grid gap-5 xl:grid-cols-[1.3fr_1fr]">
          <div className="skeleton h-[420px] w-full rounded-3xl" />
          <div className="skeleton h-[320px] w-full rounded-3xl" />
        </div>
      </div>
    );
  }

  if (!payload) {
    return (
      <EmptyState
        icon={TriangleAlert}
        title="រកមិនឃើញគម្រោង"
        description="គម្រោងនេះអាចត្រូវបានលុប ឬមិនទាន់មានទិន្នន័យនាំចេញ។"
        action={
          <Link href="/projects" className="btn btn-primary btn-sm">
            <ArrowLeft size={13} /> ត្រឡប់ទៅគម្រោង
          </Link>
        }
      />
    );
  }

  const { project, segments, speakers } = payload;

  if (!segments.length) {
    return (
      <EmptyState
        icon={Sparkles}
        title="មិនទាន់មានប្រយោគ"
        description="សូមរង់ចាំ pipeline បញ្ចប់ ឬបើក Editor ដើម្បីបន្ថែមអត្ថបទ។"
        action={
          <Link href={`/projects/${id}/editor`} className="btn btn-primary btn-sm">
            បើក Editor
          </Link>
        }
      />
    );
  }

  const mp4Available = Boolean(health?.ffmpeg);
  const incomplete = !coverage || Boolean(coverage.blocking || coverage.missing > 0 || coverage.coverage < 1);
  const exportSafeCount = coverage
    ? Math.max(0, coverage.total - coverage.translation_issues)
    : 0;
  const exportSafeRatio = coverage?.total
    ? exportSafeCount / coverage.total
    : 0;
  const firstLines = segments.slice(0, 3);

  return (
    <div className="page-enter">
      <StepRail active={4} />

      <PageHeader
        eyebrow="នាំចេញ"
        title="នាំចេញគម្រោង"
        description="ជ្រើសទម្រង់ឯកសារ គុណភាព និងបញ្ចូល subtitle ខ្មែរ។ អ្នកអាចទាញយកបានភ្លាមៗ។"
        actions={
          <>
            <Link href={`/projects/${id}/editor`} className="btn btn-ghost btn-sm">
              <ArrowLeft size={13} />
              <span className="font-khmer">ត្រឡប់ទៅ Editor</span>
            </Link>
            <button
              onClick={runExport}
              disabled={exporting || (!autoFix && (missingAudioCount > 0 || incomplete)) || copyrightBlocked}
              title={
                copyrightBlocked
                  ? "ហានិភ័យរក្សាសិទ្ធិខ្ពស់ — សូមធីកបញ្ជាក់ខាងក្រោម មុនពេលនាំចេញវីដេអូ"
                  : !autoFix && (missingAudioCount > 0 || incomplete)
                    ? "សូមបង្កើតសំឡេង និងកែប្រយោគដែលមានបញ្ហាជាមុន ឬបើកជួសជុលស្វ័យប្រវត្តិ"
                    : ""
              }
              className="btn btn-primary btn-sm"
            >
              {exporting ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <HardDriveDownload size={14} />
              )}
              <span className="font-khmer">{exporting ? "កំពុងនាំចេញ…" : "នាំចេញឥឡូវ"}</span>
            </button>
          </>
        }
      />

      {missingAudioCount > 0 && (
        <div className="mb-5 flex flex-wrap items-center gap-2 rounded-2xl border border-amber-400/20 bg-amber-400/[0.05] px-4 py-3 text-[12px] text-amber-100/80">
          <TriangleAlert size={14} />
          <span className="font-khmer">
            {autoFix
              ? `ខ្វះសំឡេងខ្មែរសម្រាប់ ${missingAudioCount} ប្រយោគ។ ជួសជុលស្វ័យប្រវត្តិនឹងបង្កើតសំឡេងទាំងនោះពេលអ្នកចុចនាំចេញ។`
              : `ខ្វះសំឡេងខ្មែរសម្រាប់ ${missingAudioCount} ប្រយោគ។ សូមបង្កើតសំឡេងឡើងវិញ មុននាំចេញ។`}
          </span>
          <button
            type="button"
            onClick={() => void regenerateMissingVoice()}
            disabled={regeneratingVoice}
            className="btn btn-soft btn-sm ml-auto"
            title="Regenerate only the missing voice lines"
          >
            {regeneratingVoice ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            <span className="font-khmer">បង្កើតតែសំឡេងដែលខ្វះ ({missingAudioCount})</span>
          </button>
          <Link
            href={`/projects/${id}/editor`}
            className="font-khmer underline-offset-4 hover:underline"
          >
            បើក Editor
          </Link>
        </div>
      )}

      {coverage?.background_present === false && coverage?.source_present !== false && payload && (
        <div className="mb-5 flex flex-wrap items-center gap-2 rounded-2xl border border-amber-400/20 bg-amber-400/[0.05] px-4 py-3 text-[12px] text-amber-100/80">
          <TriangleAlert size={14} />
          <span className="font-khmer">រកមិនឃើញសំឡេងផ្ទៃក្រោយ (background) ទេ — សូមបង្កើតវាឡើងវិញពីវីដេអូដើម មុននាំចេញ។</span>
          <button
            type="button"
            className="btn btn-soft btn-sm ml-auto"
            title="Regenerate background audio (Separate stage only)"
            onClick={() => {
              void (async () => {
                try {
                  await api.regenerateBackground(id);
                  toast("success", "កំពុងបង្កើតសំឡេងផ្ទៃក្រោយឡើងវិញនៅខាងក្រោយ។", "សំឡេងផ្ទៃក្រោយ");
                } catch (err) {
                  toast("error", serverErrorText(err, "បង្កើតសំឡេងផ្ទៃក្រោយមិនបានសម្រេច"), "សំឡេងផ្ទៃក្រោយ");
                }
              })();
            }}
          >
            <RefreshCw size={13} />
            <span className="font-khmer">បង្កើតសំឡេងផ្ទៃក្រោយឡើងវិញ</span>
          </button>
        </div>
      )}

      {(coverage?.source_missing || coverage?.source_present === false || !payload?.project?.video_url) && payload && (
        <div className="mb-5 flex flex-wrap items-center gap-2 rounded-2xl border border-rose-400/25 bg-rose-400/[0.06] px-4 py-3 text-[12px] text-rose-100/85">
          <TriangleAlert size={14} />
          <span className="font-khmer">
            រកមិនឃើញឯកសារវីដេអូដើមទេ — វាអាចត្រូវបានលុបចេញពីថាស។ សូមផ្ទុកវីដេអូដើមឡើងវិញ ដើម្បីនាំចេញវីដេអូបាន។ (Source video file is missing.)
          </span>
          <label className="btn btn-soft btn-sm ml-auto cursor-pointer" title="Re-upload the original video file">
            <span className="font-khmer">{relinking ? "កំពុងផ្ទុកឡើង…" : "ផ្ទុកវីដេអូដើមឡើងវិញ (Relink)"}</span>
            <input
              type="file"
              accept="video/*,.mkv,.avi,.mov,.mp4,.webm"
              className="hidden"
              disabled={relinking}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void relinkSource(file);
              }}
            />
          </label>
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-[1.28fr_1fr]">
        <div className="space-y-5">
          <div className="panel relative overflow-hidden p-5">
            <div className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full bg-emerald-400/10 blur-3xl" />
            <div className="flex flex-wrap items-center gap-3">
              <div className="grid h-12 w-12 place-items-center rounded-2xl border border-emerald-400/25 bg-emerald-400/10 text-emerald-300">
                <Film size={21} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate font-khmer text-[16px] font-medium text-white/90">
                  {project.title}
                </div>
                <div className="mt-0.5 text-[12px] text-white/45">
                  {formatTime(stats?.duration || 0)} · {stats?.segments} ប្រយោគ ·{" "}
                  {stats?.speakers} តួអង្គ
                </div>
              </div>
              <span className="chip chip-jade">
                <Check size={10} />
                {stats?.refined} កែរួច
              </span>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              {[
                { label: "អក្សររត់", value: "SRT + VTT" },
                { label: "សំឡេង", value: `${segments.filter((s) => s.audio_url).length} clips` },
                { label: "ភាសា", value: "ខ្មែរ" },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2.5"
                >
                  <div className="text-[11px] text-white/35">
                    {item.label}
                  </div>
                  <div className="mt-1 font-khmer text-[13px] text-white/75">{item.value}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="panel p-5">
            <div className="flex items-center gap-2">
              <span className="eyebrow text-[11px]">ទម្រង់ឯកសារ</span>
              <span className="chip text-[11px]">{mp4Available ? "MP4 រួច" : "ខ្វះ FFmpeg"}</span>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <button
                onClick={() => setFormat("bundle")}
                className={cn(
                  "rounded-2xl border p-4 text-left transition-all",
                  format === "bundle"
                    ? "border-emerald-400/35 bg-emerald-400/[0.07]"
                    : "border-white/[0.07] bg-white/[0.02] hover:border-white/15"
                )}
              >
                <div className="flex items-center justify-between">
                  <Package size={18} className="text-emerald-300" />
                  <span
                    className={cn(
                      "grid h-4 w-4 place-items-center rounded-full border",
                      format === "bundle" ? "border-emerald-400 bg-emerald-400 text-black" : "border-white/20"
                    )}
                  >
                    {format === "bundle" && <Check size={9} strokeWidth={3} />}
                  </span>
                </div>
                <div className="mt-2 font-khmer text-[13.5px] font-medium text-white/85">
                  Bundle (ZIP)
                </div>
                <div className="mt-1 font-khmer text-[12px] leading-relaxed text-white/45">
                  SRT, VTT, audio clips និង metadata — ដំណើរការគ្រប់ពេល។
                </div>
              </button>
              <button
                onClick={() => mp4Available && setFormat("mp4")}
                disabled={!mp4Available}
                title={mp4Available ? "" : "ត្រូវការ FFmpeg ដើម្បី render MP4"}
                className={cn(
                  "rounded-2xl border p-4 text-left transition-all",
                  format === "mp4"
                    ? "border-cyan-400/35 bg-cyan-400/[0.07]"
                    : "border-white/[0.07] bg-white/[0.02]",
                  mp4Available ? "hover:border-white/15" : "cursor-not-allowed opacity-45"
                )}
              >
                <div className="flex items-center justify-between">
                  <Film size={18} className="text-cyan-300" />
                  <span
                    className={cn(
                      "grid h-4 w-4 place-items-center rounded-full border",
                      format === "mp4" ? "border-cyan-400 bg-cyan-400 text-black" : "border-white/20"
                    )}
                  >
                    {format === "mp4" && <Check size={9} strokeWidth={3} />}
                  </span>
                </div>
                <div className="mt-2 font-khmer text-[13.5px] font-medium text-white/85">
                  MP4 + សំឡេងខ្មែរ
                </div>
                <div className="mt-1 font-khmer text-[12px] leading-relaxed text-white/45">
                  {mp4Available
                    ? "ជំនួសសំឡេងនិយាយដើមដោយសំឡេងខ្មែរ និងរក្សាតន្ត្រី/សំឡេងបរិយាកាស។"
                    : "FFmpeg មិនត្រូវបានរកឃើញ — ប្រើ Bundle ជំនួស។"}
                </div>
              </button>
            </div>

            <div className="mt-5 space-y-2">
              {[
                {
                  id: "autofix",
                  checked: autoFix,
                  set: setAutoFix,
                  icon: Sparkles,
                  title: "ជួសជុលស្វ័យប្រវត្តិមុននាំចេញ",
                  desc: "AI នឹងបង្កើតសំឡេងដែលខ្វះ និងកែប្រយោគដែលមានបញ្ហា មុនពេលនាំចេញ។ បើជួសជុលមិនបាន នឹងប្រាប់អ្នកឱ្យច្បាស់។",
                },
                {
                  id: "anyway",
                  // Only shown while flagged lines remain: it lets the user
                  // export even though the coverage gate is not 100% — the
                  // flagged lines export as they are. Without this toggle
                  // the export failed on the coverage gate on every click,
                  // and auto-fix could never clear it (the lines are left
                  // for manual review by design).
                  hidden: !incomplete,
                  checked: exportAnyway,
                  set: setExportAnyway,
                  icon: ShieldCheck,
                  title: "នាំចេញទោះបីជាមានសញ្ញា",
                  desc: "នាំចេញទោះបីនៅមានប្រយោគដែលមានសញ្ញាបញ្ហាបកប្រែ ដែល AI បានពិនិត្យហើយ។ ប្រយោគទាំងនោះនឹងនៅដដែល។",
                },
                {
                  id: "chinese",
                  checked: chinese,
                  set: setChinese,
                  icon: Subtitles,
                  title: "រួមបញ្ចូល subtitle ចិន",
                  desc: "បន្ថែមឯកសារ SRT ភាសាចិន",
                },
                {
                  id: "source",
                  checked: includeSource,
                  set: setIncludeSource,
                  icon: FolderArchive,
                  title: "រួមបញ្ចូលវីដេអូដើម",
                  desc: "ដាក់ឯកសារដើមក្នុង ZIP (បើតូចជាង 250MB)",
                },
                {
                  id: "burn",
                  checked: burn,
                  set: setBurn,
                  icon: Film,
                  title: "ដុត subtitle ចូលវីដេអូ",
                  desc: "MP4 ប៉ុណ្ណោះ — បិទដើម្បីនាំចេញបានលឿន; SRT/VTT នៅក្នុង ZIP",
                },
              ]
                .filter((option) => !(option as { hidden?: boolean }).hidden)
                .map((option) => {
                const Icon = option.icon;
                return (
                  <button
                    key={option.id}
                    onClick={() => option.set(!option.checked)}
                    className="flex w-full items-center gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3.5 py-3 text-left transition hover:border-white/15 hover:bg-white/[0.04]"
                  >
                    <div className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 bg-white/[0.03] text-white/45">
                      <Icon size={14} />
                    </div>
                    <div className="flex-1">
                      <div className="font-khmer text-[13px] text-white/75">{option.title}</div>
                      <div className="text-[11.5px] text-white/40">{option.desc}</div>
                    </div>
                    <span
                      className={cn(
                        "relative h-5 w-9 rounded-full border transition-all",
                        option.checked
                          ? "border-emerald-400/50 bg-emerald-400/25"
                          : "border-white/15 bg-white/[0.04]"
                      )}
                    >
                      <span
                        className={cn(
                          "absolute top-[2px] h-3.5 w-3.5 rounded-full transition-all",
                          option.checked
                            ? "left-[18px] bg-emerald-300"
                            : "left-[2px] bg-white/30"
                        )}
                      />
                    </span>
                  </button>
                );
              })}
            </div>

            {burn && (
              <div className="mt-4 rounded-xl border border-white/[0.06] bg-black/20 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-khmer text-[12.5px] text-white/65">
                    ទីតាំងអក្សររត់ (MP4)
                  </span>
                  <div className="flex gap-1.5">
                    {[
                      { id: "bottom" as const, label: "ក្រោម" },
                      { id: "top" as const, label: "លើ" },
                    ].map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setPlacement(item.id);
                          const design = readEditorDesign(id);
                          saveEditorDesign(id, { ...design, captionPosition: item.id });
                        }}
                        className={cn(
                          "rounded-full border px-3 py-1 font-khmer text-[11.5px] transition",
                          placement === item.id
                            ? "border-cyan-400/35 bg-cyan-400/10 text-cyan-200"
                            : "border-white/10 text-white/40 hover:text-white/70"
                        )}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="mt-3 flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={cover}
                    onChange={(event) => setCover(event.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-cyan-400"
                  />
                  <span className="font-khmer text-[12px] leading-relaxed text-white/60">
                    គ្របអក្សរដើមក្នុងវីដេអូ
                    <span className="block text-[11px] text-white/30">
                      ប្រើពេលវីដេអូដើមមាន subtitle ដុតក្នុងរូប។ ប្រព័ន្ធនឹងព្រិល ឬគ្របតំបន់ខាងក្រោម។
                    </span>
                  </span>
                </label>

                {cover && (
                  <>
                    <div className="mt-2 flex gap-1.5 pl-6">
                      {[
                        { id: "blur" as const, label: "ព្រិល (blur)" },
                        { id: "solid" as const, label: "គ្របខ្មៅ" },
                      ].map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setCoverMode(item.id)}
                          className={cn(
                            "rounded-lg border px-2.5 py-1 font-khmer text-[12px] transition",
                            coverMode === item.id
                              ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                              : "border-white/10 text-white/40 hover:text-white/70"
                          )}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                    <div className="mt-3">
                      <div className="mb-1.5 flex items-center justify-between">
                        <span className="font-khmer text-[12px] text-white/50">
                          អូសតំបន់អក្សរដើមលើរូបគំរូ
                        </span>
                        <span className="text-[11px] tabular-nums text-white/30">
                          {Math.round(regionBox[0] * 100)},{Math.round(regionBox[1] * 100)} ·{" "}
                          {Math.round(regionBox[2] * 100)}×{Math.round(regionBox[3] * 100)}%
                        </span>
                      </div>
                      <div
                        ref={frameRef}
                        className="relative w-full overflow-hidden rounded-xl border border-white/10 bg-black/50"
                        style={{ aspectRatio: "16 / 9" }}
                      >
                        {payload?.project.thumbnail_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={assetUrl(payload.project.thumbnail_url) || ""}
                            alt=""
                            className="h-full w-full object-cover opacity-80"
                          />
                        ) : (
                          <div className="grid h-full w-full place-items-center font-khmer text-[12px] text-white/35">
                            គ្មានរូបគំរូ — តំបន់នឹងត្រូវអនុវត្តលើវីដេអូ
                          </div>
                        )}
                        {!cover && (
                          <div
                            className={cn(
                              "pointer-events-none absolute inset-x-4 font-khmer text-[13px] text-white",
                              placement === "top" ? "top-3 text-center" : "bottom-3 text-center"
                            )}
                          >
                            អក្សរខ្មែរគំរូ
                          </div>
                        )}
                        <div
                          onPointerDown={startDrag}
                          onPointerMove={moveDrag}
                          onPointerUp={endDrag}
                          onPointerCancel={endDrag}
                          className={cn(
                            "absolute cursor-move touch-none border-2 border-cyan-300/80",
                            coverMode === "blur"
                              ? "bg-cyan-300/10 backdrop-blur-[3px]"
                              : "bg-black"
                          )}
                          style={{
                            left: `${regionBox[0] * 100}%`,
                            top: `${regionBox[1] * 100}%`,
                            width: `${regionBox[2] * 100}%`,
                            height: `${regionBox[3] * 100}%`,
                          }}
                        >
                          <span className="absolute -top-5 left-0 rounded bg-cyan-300 px-1 py-0.5 text-[10px] font-semibold text-black">
                            អូស
                          </span>
                        </div>
                      </div>
                      <p className="mt-1.5 font-khmer text-[11.5px] leading-relaxed text-white/30">
                        តំបន់នេះនឹងត្រូវព្រិល ឬគ្រប ហើយអក្សរខ្មែរនឹងដាក់នៅ{" "}
                        {placement === "top" ? "ខាងលើ" : "ខាងក្រោម"}។
                      </p>
                    </div>
                  </>
                )}
              </div>
            )}

            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="font-khmer text-[12px] text-white/50">គុណភាព</span>
                  <span className="text-[11px] text-white/35">MP4</span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {QUALITY.map((item) => (
                    <button
                      key={item.id}
                      onClick={() => setQuality(item.id)}
                      className={cn(
                        "rounded-lg border px-2 py-2 text-center transition-all",
                        quality === item.id
                          ? "border-cyan-400/35 bg-cyan-400/10 text-cyan-200"
                          : "border-white/[0.07] bg-white/[0.02] text-white/40 hover:border-white/15"
                      )}
                    >
                      <div className="text-[12.5px] font-medium">{item.label}</div>
                      <div className="text-[11px] opacity-60">{item.desc}</div>
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="font-khmer text-[12px] text-white/50">តន្ត្រី និងសំឡេងបរិយាកាស</span>
                  <span className="text-[9.5px] text-white/35">{volume}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={volume}
                  onChange={(event) => setVolume(Number(event.target.value))}
                  className="mt-3 w-full accent-emerald-400"
                />
                <div className="mt-1 flex justify-between text-[11px] text-white/35">
                  <span>ស្ងាត់</span>
                  <span>បញ្ចូល BGM</span>
                </div>
              </div>
            </div>

            {/* Phase 1 — Copyright Risk Check: shown above the export
                button. High risk never hard-blocks export — the video
                export button stays disabled only until the user ticks
                the acknowledgement below. */}
            <CopyrightRiskCheck
              check={copyrightCheck}
              loading={copyrightLoading}
              error={copyrightError}
              onRefresh={() => void loadCopyrightCheck()}
            />
            {needsCopyrightAck && (
              <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-xl border border-rose-400/25 bg-rose-400/[0.06] px-3.5 py-3">
                <input
                  type="checkbox"
                  checked={copyrightAcknowledged}
                  onChange={(event) => setCopyrightAcknowledged(event.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-rose-400"
                />
                <span className="font-khmer text-[12.5px] leading-relaxed text-rose-100/85">
                  ខ្ញុំយល់ថាការពិនិត្យនេះមិនអាចធានាថាមិនជាប់រក្សាសិទ្ធិទេ ហើយខ្ញុំទទួលខុសត្រូវលើការផុសវីដេអូនេះ
                </span>
              </label>
            )}

            <button
              onClick={runExport}
              disabled={exporting || (!autoFix && (missingAudioCount > 0 || incomplete)) || copyrightBlocked}
              title={
                copyrightBlocked
                  ? "ហានិភ័យរក្សាសិទ្ធិខ្ពស់ — សូមធីកបញ្ជាក់ខាងលើ មុនពេលនាំចេញវីដេអូ"
                  : !autoFix && (missingAudioCount > 0 || incomplete)
                    ? "សូមបង្កើតសំឡេង និងកែប្រយោគដែលមានបញ្ហាជាមុន ឬបើកជួសជុលស្វ័យប្រវត្តិ"
                    : ""
              }
              className="btn btn-primary mt-5 w-full"
            >
              {exporting ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  <span className="font-khmer">កំពុងបង្កើតឯកសារ…</span>
                </>
              ) : (
                <>
                  <HardDriveDownload size={16} />
                  <span className="font-khmer">នាំចេញគម្រោង</span>
                </>
              )}
            </button>
            {exporting && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2.5">
                <p className="min-w-0 flex-1 font-khmer text-[12px] text-white/60">
                  {exportPhase || "កំពុងនាំចេញ…"}
                </p>
                <span className="shrink-0 text-[11px] tabular-nums text-white/40">
                  រយៈពេល {formatTime(exportElapsed)}
                </span>
                <button type="button" onClick={cancelExport} className="btn btn-ghost btn-sm shrink-0">
                  <span className="font-khmer">បោះបង់</span>
                </button>
              </div>
            )}
            {autofixReport &&
              (autofixReport.problems.length > 0 ||
                autofixReport.fixed.length > 0 ||
                autofixReport.still_missing.length > 0 ||
                Boolean(autofixReport.audio?.error)) && (
                <div className="mt-3 space-y-2 rounded-xl border border-white/[0.06] bg-black/20 p-3.5">
                  <div className="flex items-center gap-2">
                    <Sparkles size={13} className="text-cyan-300" />
                    <span className="font-khmer text-[12.5px] font-medium text-white/75">
                      ជួសជុលស្វ័យប្រវត្តិ
                    </span>
                    {autofixReport.attempts ? (
                      <span className="ml-auto text-[11px] tabular-nums text-white/35">
                        ព្យាយាម {autofixReport.attempts}/2
                      </span>
                    ) : null}
                  </div>
                  {autofixReport.problems.length > 0 && (
                    <div>
                      <div className="font-khmer text-[11.5px] text-white/40">រកឃើញបញ្ហា៖</div>
                      <ul className="mt-1 space-y-0.5">
                        {autofixReport.problems.map((item) => (
                          <li key={item} className="font-khmer text-[12px] leading-relaxed text-white/60">
                            • {item}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {autofixReport.fixed.length > 0 && (
                    <div>
                      <div className="font-khmer text-[11.5px] text-emerald-300/80">បានជួសជុល៖</div>
                      <ul className="mt-1 space-y-0.5">
                        {autofixReport.fixed.map((item) => (
                          <li
                            key={item}
                            className="flex items-start gap-1.5 font-khmer text-[12px] leading-relaxed text-emerald-200/80"
                          >
                            <Check size={12} className="mt-0.5 shrink-0" /> {item}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {autofixReport.still_missing.length > 0 && (
                    <div className="rounded-lg border border-amber-400/20 bg-amber-400/[0.05] px-2.5 py-2">
                      <div className="font-khmer text-[11.5px] text-amber-300/90">នៅត្រូវការអ្នក៖</div>
                      <ul className="mt-1 space-y-0.5">
                        {autofixReport.still_missing.map((item) => (
                          <li
                            key={item}
                            className="flex items-start gap-1.5 font-khmer text-[12px] leading-relaxed text-amber-100/75"
                          >
                            <TriangleAlert size={12} className="mt-0.5 shrink-0" /> {item}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {autofixReport.audio?.error && (
                    <div className="rounded-lg border border-rose-400/25 bg-rose-400/[0.07] px-2.5 py-2">
                      <div className="font-khmer text-[11.5px] text-rose-300/90">
                        ហេតុផលដែលសំឡេងមិនទាន់បានបង្កើត៖
                      </div>
                      <p className="mt-1 font-khmer text-[12px] leading-relaxed text-rose-100/80">
                        {autofixReport.audio.error}
                      </p>
                      {autofixReport.audio.failures &&
                        Object.keys(autofixReport.audio.failures).length > 0 && (
                          <p className="mt-1 text-[11px] tabular-nums text-rose-200/50">
                            {Object.entries(autofixReport.audio.failures)
                              .map(([kind, count]) => `${kind}: ${count}`)
                              .join(" · ")}
                          </p>
                        )}
                    </div>
                  )}
                </div>
              )}
          </div>

          <div className="panel p-5">
            <div className="flex items-center gap-2">
              <Subtitles size={14} className="text-cyan-300" />
              <span className="font-khmer text-[12px] font-medium text-white/70">មើល subtitle ខ្មែរ</span>
            </div>
            <div className="mt-3 space-y-2">
              {firstLines.map((segment) => (
                <div
                  key={segment.id}
                  className="rounded-xl border border-white/[0.06] bg-black/20 px-3.5 py-2.5"
                >
                  <div className="flex items-center justify-between text-[11px] tabular-nums text-white/35">
                    <span>#{segment.idx + 1}</span>
                    <span>
                      {formatTime(segment.start, true)} → {formatTime(segment.end, true)}
                    </span>
                  </div>
                  <div className="mt-1 font-khmer text-[13px] leading-relaxed text-white/70">
                    {segment.text_km_final || segment.text_km_draft}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="space-y-5">
          <div className="panel p-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck size={15} className={incomplete ? "text-amber-300" : "text-emerald-300"} />
                  <span className="font-khmer text-[13px] font-medium text-white/75">
                    ប្រយោគគ្មានសញ្ញាបញ្ហា
                  </span>
                </div>
                <span className={cn("chip text-[11px]", incomplete ? "chip-gold" : "chip-jade")}>
                  {coverage ? `${(exportSafeRatio * 100).toFixed(1)}%` : "—"}
                </span>
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/[0.06]">
                <div
                  className={cn(
                    "h-full rounded-full",
                    incomplete ? "bg-gradient-to-r from-amber-400 to-rose-400" : "bg-gradient-to-r from-emerald-400 to-cyan-400"
                  )}
                  style={{ width: `${Math.max(2, Math.min(100, exportSafeRatio * 100))}%` }}
                />
              </div>
              <div className="mt-3 flex items-center justify-between text-[12px] text-white/40">
                {coverage ? (
                  <>
                    <span className="font-khmer">
                      ឆ្លងកាត់ {exportSafeCount}/{coverage.total} ប្រយោគ · អក្សរខ្មែរ {coverage.missing === 0 && missingAudioCount === 0 ? "100%" : `${((coverage.coverage * 100).toFixed(1))}%`}{missingAudioCount > 0 ? ` · ខ្វះសំឡេង ${missingAudioCount}` : ""}
                    </span>
                    {incomplete && <span className="font-khmer text-amber-300/80">ត្រូវកែ {coverage.translation_issues}</span>}
                  </>
                ) : (
                  <span className="font-khmer text-amber-200/70">មិនទាន់បានពិនិត្យស្ថានភាពនាំចេញ</span>
                )}
              </div>
              <button
                type="button"
                onClick={checkExportReadiness}
                disabled={checkingReady}
                className="btn btn-primary mt-4 w-full"
              >
                <RefreshCw size={14} className={checkingReady ? "animate-spin" : ""} />
                <span className="font-khmer">
                  {checkingReady ? "កំពុងពិនិត្យស្ថានភាព" : "ពិនិត្យ និងធ្វើបច្ចុប្បន្នភាព"}
                </span>
              </button>
              {coverage && incomplete && (
                <div className="mt-3 rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-3">
                  <span className="font-khmer text-[12.5px] leading-relaxed text-amber-100/70">
                    អាចឱ្យ AI ពិនិត្យឡើងវិញ និងកែតែប្រយោគដែលមានកំហុសច្បាស់។ ប្រយោគមិនច្បាស់នឹងនៅក្នុងបញ្ជីពិនិត្យ។
                  </span>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void repairTranslationIssues()}
                      disabled={repairingIssues || checkingReady}
                      className="btn btn-primary btn-sm disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <Sparkles size={13} className={repairingIssues ? "animate-pulse" : ""} />
                      <span className="font-khmer">
                        {repairingIssues ? "កំពុងពិនិត្យ និងកែប្រយោគ…" : "AI ពិនិត្យ និងកែបញ្ហា"}
                      </span>
                    </button>
                    <Link href={`/projects/${id}/editor?issues=1`} className="btn btn-soft btn-sm shrink-0">
                      <TriangleAlert size={13} />
                      <span className="font-khmer">ពិនិត្យ {coverage.translation_issues} ប្រយោគដោយដៃ</span>
                    </Link>
                  </div>
                </div>
              )}
              {repairResult && (
                <div className="mt-3 space-y-2 border-t border-white/[0.06] pt-3">
                  {repairResult.fixed && repairResult.fixed.length > 0 && (
                    <div className="flex items-start gap-2 rounded-xl border border-emerald-400/20 bg-emerald-400/[0.05] px-3 py-2.5">
                      <Check size={13} className="mt-0.5 shrink-0 text-emerald-300" />
                      <p className="font-khmer text-[12.5px] leading-relaxed text-emerald-100/80">
                        AI បានកែ {repairResult.fixed.length} ប្រយោគ៖{" "}
                        {repairResult.fixed.map((item) => `#${item.idx + 1}`).join(", ")}
                      </p>
                    </div>
                  )}
                  {repairResult.passed && repairResult.passed.length > 0 && (
                    <div className="flex items-start gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5">
                      <Check size={13} className="mt-0.5 shrink-0 text-white/50" />
                      <p className="font-khmer text-[12.5px] leading-relaxed text-white/70">
                        AI បានបញ្ជាក់ {repairResult.passed.length} ប្រយោគ៖{" "}
                        {repairResult.passed.map((idx) => `#${idx + 1}`).join(", ")}
                      </p>
                    </div>
                  )}
                  {repairResult.needs_human && repairResult.needs_human.length > 0 && (
                    <div className="rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-3 py-2.5">
                      <p className="font-khmer text-[12.5px] font-medium leading-relaxed text-amber-200">
                        នៅសល់ {repairResult.needs_human.length} ប្រយោគត្រូវអ្នកពិនិត្យដោយដៃ — AI បានពិនិត្យ 2 ដងហើយតែមិនអាចកែបាន៖
                      </p>
                      <ul className="mt-2 space-y-1.5">
                        {repairResult.needs_human.map((item) => (
                          <li key={item.segment_id ?? item.idx} className="font-khmer text-[12.5px] leading-relaxed text-amber-100/75">
                            #{item.idx + 1}
                            {item.kinds && item.kinds.length > 0 && (
                              <> ({item.kinds.map((k) => FLAG_KIND_LABELS[k] ?? k).join(", ")})</>
                            )}
                            {item.reason ? <> — {item.reason}</> : null}
                          </li>
                        ))}
                      </ul>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void repairTranslationIssues()}
                          disabled={repairingIssues}
                          className="btn btn-soft btn-sm"
                          title="Retry the AI check for the remaining lines only"
                        >
                          {repairingIssues ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                          <span className="font-khmer">ពិនិត្យ AI ម្តងទៀត (Retry failed)</span>
                        </button>
                        <Link href={`/projects/${id}/editor?issues=1`} className="btn btn-ghost btn-sm">
                          <TriangleAlert size={13} />
                          <span className="font-khmer">បើកប្រយោគទាំងនេះក្នុង Editor</span>
                        </Link>
                      </div>
                    </div>
                  )}
                  {repairResult.skipped ? (
                    <p className="font-khmer text-[12px] leading-relaxed text-white/40">
                      {repairResult.skipped} ប្រយោគបានពិនិត្យរួចហើយកាលពីមុន — AI មិនសួរម្តងទៀតទេ រហូតដល់អ្នកកែអត្ថបទរបស់វា។
                    </p>
                  ) : null}
                </div>
              )}
              {remainingLines.length > 0 && (
                <div className="mt-3 space-y-1.5 border-t border-white/[0.06] pt-3">
                  <p className="font-khmer text-[12.5px] font-medium text-white/60">
                    ប្រយោគដែលនៅសល់ ({remainingLines.length})៖
                  </p>
                  <ul className="space-y-1.5">
                    {remainingLines.slice(0, 6).map((line) => (
                      <li key={line.segmentId} className="font-khmer text-[12.5px] leading-relaxed text-white/70">
                        #{line.idx + 1} ({line.kinds.map((k) => FLAG_KIND_LABELS[k] ?? k).join(", ")})
                        {line.reason ? <> — {line.reason}</> : null}
                      </li>
                    ))}
                  </ul>
                  {remainingLines.length > 6 && (
                    <p className="font-khmer text-[12px] text-white/40">
                      និង {remainingLines.length - 6} ប្រយោគទៀត
                    </p>
                  )}
                </div>
              )}
          </div>

          <div className="panel relative overflow-hidden p-5">
            <div className="pointer-events-none absolute -left-16 -top-20 h-48 w-48 rounded-full bg-cyan-400/10 blur-3xl" />
            <div className="flex items-center justify-between">
              <div>
                <div className="eyebrow mb-1">ទាញយក</div>
                <h3 className="font-khmer text-[16px] font-medium text-white/90">ឯកសារនាំចេញ</h3>
              </div>
              <span className={cn("chip text-[11px]", result ? "chip-jade" : "")}>
                {result ? "រួចរាល់" : "រងចាំ"}
              </span>
            </div>

            {result ? (
              <div className="mt-4 space-y-2">
                {result.warning && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-3 py-2.5">
                    <TriangleAlert size={13} className="mt-0.5 shrink-0 text-amber-300" />
                    <p className="font-khmer text-[12.5px] leading-relaxed text-amber-200/80">
                      {result.warning}
                    </p>
                  </div>
                )}
                {result.files.map((file) => {
                  const Icon = KIND_ICON[file.kind] || FileText;
                  return (
                    <a
                      key={file.filename}
                      href={assetUrl(file.url)}
                      target="_blank"
                      rel="noreferrer"
                      download
                      className="flex items-center gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3.5 py-3 transition hover:border-emerald-400/25 hover:bg-emerald-400/[0.04]"
                    >
                      <div className="grid h-9 w-9 place-items-center rounded-lg border border-white/10 bg-white/[0.03] text-emerald-300">
                        <Icon size={15} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-khmer text-[13px] text-white/80">
                          {file.name}
                        </div>
                        <div className="text-[11.5px] text-white/40">
                          {formatBytes(file.size)} · {file.filename}
                        </div>
                      </div>
                      <Download size={14} className="shrink-0 text-white/30" />
                    </a>
                  );
                })}
                {result.zip_url && (
                  <a
                    href={assetUrl(result.zip_url)}
                    download
                    className="btn btn-primary btn-sm mt-2 w-full"
                  >
                    <Download size={14} />
                    <span className="font-khmer">ទាញយក ZIP ទាំងអស់</span>
                  </a>
                )}
                <SaveToComputer
                  projectId={id}
                  files={result.files}
                  deleteAfterDownload={deleteAfterDownload}
                />
              </div>
            ) : (
              <div className="mt-6 flex flex-col items-center justify-center py-10 text-center">
                <div className="grid h-14 w-14 place-items-center rounded-2xl border border-white/10 bg-white/[0.03] text-white/30">
                  <Download size={22} />
                </div>
                <div className="mt-3 font-khmer text-[13px] text-white/50">មិនទាន់មានឯកសារ</div>
                <p className="mt-1 max-w-[220px] font-khmer text-[12px] leading-relaxed text-white/35">
                  ចុច "នាំចេញគម្រោង" ដើម្បីបង្កើត SRT, VTT និងសំឡេងខ្មែរ។
                </p>
              </div>
            )}
          </div>

          <div className="panel p-5">
            <div className="flex items-center gap-2">
              <Info size={14} className="text-cyan-300" />
              <span className="font-khmer text-[13.5px] font-medium text-white/75">ព័ត៌មានបច្ចេកទេស</span>
            </div>
            <div className="mt-3 space-y-2 text-[12px]">
              {[
                ["FFmpeg", health?.ffmpeg ? "រកឃើញ" : "មិនរកឃើញ"],
                ["Edge TTS", health?.edge_tts ? "រកឃើញ" : "មិនរកឃើញ"],
                ["ប្រយោគ", String(segments.length)],
                ["តួអង្គ", String(speakers.length)],
                ["កែរួច", `${stats?.refined}/${stats?.segments}`],
              ].map(([label, value]) => (
                <div key={label} className="flex items-center justify-between">
                  <span className="text-white/30">{label}</span>
                  <span
                    className={cn(
                      "font-khmer",
                      value === "មិនរកឃើញ" ? "text-amber-300/80" : "text-white/60"
                    )}
                  >
                    {value}
                  </span>
                </div>
              ))}
            </div>
            <div className="mt-4 hairline" />
            <div className="mt-3 flex items-center gap-2 text-[12px] text-white/40">
              <AudioLines size={12} className="text-emerald-300/70" />
              <span className="font-khmer">
                សំឡេងត្រូវបានបង្កើតដោយ {health?.tts_provider === "edge" ? "Edge TTS" : "demo engine"}។
              </span>
            </div>
          </div>

          <div className="panel p-5">
            <div className="flex items-center gap-2">
              <Sparkles size={14} className="text-gold-400" />
              <span className="font-khmer text-[13.5px] font-medium text-white/75">ជំហានបន្ទាប់</span>
            </div>
            <div className="mt-3 space-y-2">
              <Link href={`/projects/${id}/editor`} className="btn btn-ghost btn-sm w-full justify-start">
                <ArrowLeft size={13} />
                <span className="font-khmer">ត្រឡប់ទៅកែអត្ថបទ</span>
              </Link>
              <Link href="/" className="btn btn-ghost btn-sm w-full justify-start">
                <Sparkles size={13} />
                <span className="font-khmer">បង្កើតគម្រោងថ្មី</span>
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
