"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  BellOff,
  CheckCircle2,
  Circle,
  Clock3,
  Cpu,
  Download,
  Loader2,
  Pause,
  RotateCcw,
  Sparkles,
  Square,
  TriangleAlert,
  Wifi,
  WifiOff,
} from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { StatusBadge } from "@/components/StatusBadge";
import { useToast } from "@/components/ToastProvider";
import { api } from "@/lib/api";
import { FALLBACK_META } from "@/lib/meta";
import type { JobErrorCode, JobStageState, JobState, Project, StageState, StageTiming } from "@/lib/types";
import { cn, estimateRemaining, formatTime } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { notifyJobEvent, notifyPermission, playBeep, requestNotifyPermission } from "@/lib/notify";

type ErrorGuide = {
  code: string;
  title: string;
  cause: string;
  steps: string[];
  cmd?: string;
  href?: string;
  hrefLabel?: string;
};

function khmerError(raw?: string | null, projectId?: string): ErrorGuide {
  const text = (raw || "").toLowerCase();
  if (text.includes("ការបកប្រែបរាជ័យនៅប្រយោគ")) {
    const segmentNumber = raw?.match(/ប្រយោគ\s*(\d+)/)?.[1];
    return {
      code: "TRANSLATION_OUTPUT",
      title: "ត្រូវកែប្រយោគបកប្រែ",
      cause: segmentNumber
        ? `ប្រយោគ #${segmentNumber} មិនបានត្រឡប់ជាអក្សរខ្មែរត្រឹមត្រូវទេ។ ការងារដែលបានបញ្ចប់ត្រូវបានរក្សាទុក។`
        : "មានប្រយោគមួយមិនបានត្រឡប់ជាអក្សរខ្មែរត្រឹមត្រូវទេ។ ការងារដែលបានបញ្ចប់ត្រូវបានរក្សាទុក។",
      steps: [
        "ពិនិត្យអត្ថបទចិន និងអត្ថបទខ្មែរនៅប្រយោគដែលបានរាយ",
        "កែអក្សរថៃ/ឡាវ ឬជ្រើសប្រយោគខ្មែរត្រឹមត្រូវក្នុង Editor",
        "ត្រឡប់មកទីនេះ ហើយព្យាយាមបន្តម្តងទៀត",
      ],
      href: projectId ? `/projects/${projectId}/editor` : undefined,
      hrefLabel: "បើក Editor",
    };
  }
  if (
    text.includes("speaker gender is not confirmed") ||
    text.includes("gender is not confirmed")
  ) {
    return {
      code: "SPEAKER_GENDER",
      title: "ត្រូវបញ្ជាក់ភេទតួអង្គ",
      cause: "សំឡេងខ្មែរត្រូវគ្នានឹងភេទតួអង្គ។ តួអង្គខ្លះមិនទាន់កំណត់ភេទ។",
      steps: [
        "បើកជ្រើសសំឡេងតួអង្គ",
        "ជ្រើស ស្រី ឬ ប្រុស សម្រាប់តួអង្គដែលបានរាយ",
        "ត្រឡប់មក ហើយចុចព្យាយាមម្តងទៀត",
      ],
      href: projectId ? `/projects/${projectId}/casting` : undefined,
      hrefLabel: "បើកជ្រើសសំឡេងតួអង្គ",
    };
  }
  if (
    text.includes("have no identified speaker") ||
    text.includes("speaker assignments")
  ) {
    return {
      code: "SPEAKER_ASSIGNMENT",
      title: "ត្រូវកំណត់តួអង្គឱ្យប្រយោគ",
      cause: "មានប្រយោគសន្ទនាមួយចំនួនមិនទាន់មានតួអង្គ ដូច្នេះមិនអាចជ្រើសសំឡេងបានទេ។",
      steps: [
        "បើក Editor ឬជ្រើសសំឡេងតួអង្គ",
        "កំណត់តួអង្គសម្រាប់ប្រយោគដែលខ្វះ",
        "ត្រឡប់មក ហើយចុចព្យាយាមម្តងទៀត",
      ],
      href: projectId ? `/projects/${projectId}/casting` : undefined,
      hrefLabel: "បើកជ្រើសសំឡេងតួអង្គ",
    };
  }
  if (
    text.includes("voice synthesis failed") ||
    text.includes("edge-tts") ||
    text.includes("tts")
  ) {
    return {
      code: "TTS_PROVIDER",
      title: "បង្កើតសំឡេងខ្មែរមិនបាន",
      cause: "សេវាបង្កើតសំឡេង (Edge TTS) មិនអាចភ្ជាប់បាន ឬសំឡេងដែលបានជ្រើសមិនគាំទ្រ។",
      steps: [
        "ពិនិត្យអ៊ីនធឺណិត",
        "សាកល្បងសំឡេងតួអង្គក្នុងទំព័រជ្រើសសំឡេង",
        "ចុចព្យាយាមម្តងទៀត",
      ],
      href: projectId ? `/projects/${projectId}/casting` : undefined,
      hrefLabel: "បើកជ្រើសសំឡេងតួអង្គ",
    };
  }
  if (text.includes("ffmpeg") || text.includes("merg")) {
    return {
      code: "FFMPEG_MISSING",
      title: "ខ្វះ FFmpeg",
      cause: "ម៉ាស៊ីនមិនអាចបញ្ចូលវីដេអូ និងសំឡេងដោយសារ FFmpeg មិនមាន។",
      steps: ["ដំឡើង FFmpeg", "ចុច Re-check ក្នុង Settings", "ព្យាយាមម្តងទៀត"],
      cmd: "winget install --id Gyan.FFmpeg -e",
    };
  }
  if (text.includes("disk") || text.includes("space") || text.includes("no space")) {
    return {
      code: "DISK_FULL",
      title: "ទំហំថាសបណ្ដោះអាសន្នមិនគ្រប់គ្រាន់",
      cause: "វីដេអូនេះត្រូវការទំហំទំនេរច្រើនជាងថាសបច្ចុប្បន្នមាន។",
      steps: ["បើក Settings ហើយជ្រើសថតបណ្ដោះអាសន្នលើថាសផ្សេង", "រក្សាទុកការកំណត់", "ត្រឡប់មកទីនេះ ហើយសាកម្ដងទៀត"],
      href: "/settings",
    };
  }
  if (text.includes("drm")) {
    return {
      code: "DRM",
      title: "វីដេអូការពារ DRM",
      cause: "វីដេអូនេះមានការការពារ DRM ហើយមិនអាចទាញយកបានទេ។",
      steps: ["ប្រើវីដេអូផ្សេង", "ឬដំឡើងឯកសារផ្ទាល់ខ្លួន"],
    };
  }
  if (text.includes("geo") || text.includes("not available in your country")) {
    return {
      code: "GEO_BLOCKED",
      title: "វីដេអូត្រូវបានហាមតាមតំបន់",
      cause: "វីដេអូនេះមិនអាចចូលមើលបានពីទីតាំងរបស់អ្នកទេ។",
      steps: ["សាកល្បងវីដេអូផ្សេង", "ឬដំឡើងឯកសារផ្ទាល់ខ្លួន"],
    };
  }
  if (text.includes("401") || text.includes("403") || text.includes("api key") || text.includes("auth")) {
    return {
      code: "AUTH_LLM",
      title: "Key AI មិនត្រឹមត្រូវ",
      cause: "Gemini/Claude key បានផុតកំណត់ ឬមិនត្រឹមត្រូវ។",
      steps: ["បើក Settings", "បញ្ចូល key ថ្មី", "ចុច Re-check"],
    };
  }
  if (text.includes("429") || text.includes("rate limit")) {
    return {
      code: "RATE_LIMIT",
      title: "AI កំពុងកំណត់អត្រា",
      cause: "អ្នកបានផ្ញើសំណើច្រើនពេកក្នុងរយៈពេលខ្លី។",
      steps: ["រង់ចាំ ១-២ នាទី", "ព្យាយាមម្តងទៀត"],
    };
  }
  if (text.includes("network") || text.includes("timeout") || text.includes("connection")) {
    return {
      code: "NETWORK",
      title: "បណ្តាញមានបញ្ហា",
      cause: "ការតភ្ជាប់ទៅសេវាកម្មខាងក្រៅបានដាច់ ឬយឺត។",
      steps: ["ពិនិត្យអ៊ីនធឺណិត", "ព្យាយាមម្តងទៀត"],
    };
  }
  const detail = (raw || "").trim();
  return {
    code: "UNKNOWN",
    title: "ដំណើរការបរាជ័យ",
    cause: detail
      ? `កំហុស៖ ${detail.slice(0, 260)}`
      : "មានបញ្ហាមិនស្គាល់ក្នុងដំណាក់កាលនេះ។",
    steps: ["មើលព័ត៌មានបច្ចេកទេស", "ព្យាយាមម្តងទៀត", "បើនៅតែខុស សូមផ្ញើ log"],
  };
}

// ---- P1-P10 helpers ----
// The 11 canonical stages (backend pipeline/demo_data.py STAGES).
// FALLBACK_META in the repo predates the "verify" stage, so the local
// fallback is built here — never render fewer than 11 stages.
const STAGE_11_FALLBACK: { key: string; label: string; label_en: string }[] = [
  { key: "ingest", label: "នាំចូលវីដេអូ", label_en: "Ingest" },
  { key: "separate", label: "ញែកសំឡេង", label_en: "Separate audio" },
  { key: "stt", label: "ស្តាប់ភាសាចិន", label_en: "Speech to text" },
  { key: "diarize", label: "ញែកតួអង្គ", label_en: "Diarization" },
  { key: "translate", label: "បកប្រែជាខ្មែរ", label_en: "Translate" },
  { key: "refine", label: "កែសម្រួលភាសា", label_en: "Refine" },
  { key: "verify", label: "ផ្ទៀងផ្ទាត់អត្ថន័យ", label_en: "Verify meaning" },
  { key: "tts", label: "បង្កើតសំឡេង", label_en: "Voice synthesis" },
  { key: "style", label: "កែសំឡេង", label_en: "Voice styling" },
  { key: "timing", label: "ផ្គូផ្គងពេលវេលា", label_en: "Timing" },
  { key: "render", label: "បង្កើតឯកសារ", label_en: "Render" },
];

function fallbackStages11(): StageState[] {
  return STAGE_11_FALLBACK.map((stage) => ({
    key: stage.key,
    label: stage.label,
    label_en: stage.label_en,
    status: "pending" as const,
    pct: 0,
  }));
}

// P6: map the backend job_state.stages contract onto the page's StageState.
function jobStagesToStageStates(job: JobState | null): StageState[] | null {
  if (!job?.stages?.length) return null;
  return job.stages.map((stage: JobStageState) => ({
    key: stage.key,
    label: stage.label_km,
    label_en: stage.label_en,
    status:
      stage.status === "failed"
        ? "error"
        : stage.status === "waiting"
          ? "pending"
          : stage.status,
    pct: stage.status === "done" ? 100 : stage.status === "running" ? 50 : 0,
  }));
}

export default function ProcessingPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id as string;
  const router = useRouter();
  const { toast } = useToast();

  const [project, setProject] = useState<Project | null>(null);
  const [timings, setTimings] = useState<StageTiming[]>([]);
  const [stages, setStages] = useState<StageState[]>([]);
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState("queued");
  const [error, setError] = useState<string | null>(null);
  const [jobState, setJobState] = useState<JobState | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [live, setLive] = useState(false);
  const [connection, setConnection] = useState<"live" | "reconnecting" | "polling">("reconnecting");
  const [cancelling, setCancelling] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [resuming, setResuming] = useState(false);
  // P3/P4/P6/P10 state
  const [showTech, setShowTech] = useState(false);
  const [retryingStage, setRetryingStage] = useState<string | null>(null);
  const [downloadingLog, setDownloadingLog] = useState(false);
  const [notifyOn, setNotifyOn] = useState(false);
  const [counts, setCounts] = useState<{
    sentence_count: number | null;
    speaker_count: number | null;
    translated_count: number | null;
    total_sentences: number | null;
  }>({ sentence_count: null, speaker_count: null, translated_count: null, total_sentences: null });
  const autoResumedFor = useRef<number | null>(null);
  const notifiedFor = useRef<string | null>(null);
  const prevCooldown = useRef(0);
  const [confirming, setConfirming] = useState<string | null>(null);
  const startedAt = useRef(Date.now());
  const redirected = useRef(false);
  const [redirecting, setRedirecting] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // F18b: the timings poll used to keep running every 5s after the job
  // reached a terminal status, until unmount. It now stops on terminal
  // status (the effect re-runs when `status` changes and returns early).
  const isTerminalStatus = ["ready", "failed", "cancelled", "exported", "paused"].includes(status);
  useEffect(() => {
    if (!id || isTerminalStatus) return;
    let active = true;
    const refresh = () => api.projectTimings(id).then((result) => {
      if (active) setTimings(result.timings);
    }).catch(() => undefined);
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [id, isTerminalStatus]);

  const applyStages = useCallback((next: StageState[]) => {
    if (next && next.length) setStages(next);
  }, []);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    let es: EventSource | null = null;
    let reconnectTimer: number | undefined;
    let stableTimer: number | undefined;
    let pollTimer: number | undefined;
    let redirectTimer: number | undefined;
    let attempt = 0;
    const terminalStatuses = ["ready", "failed", "cancelled", "exported", "paused"];

    const stopPolling = () => {
      if (pollTimer) window.clearInterval(pollTimer);
      pollTimer = undefined;
    };
    const stopAll = () => {
      setLive(false);
      es?.close();
      es = null;
      stopPolling();
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (stableTimer) window.clearTimeout(stableTimer);
    };

    const applyData = (data: {
      status: string;
      progress: number;
      current_stage?: string | null;
      stage_states: StageState[];
      error: string | null;
      duration?: number;
      job_state?: JobState | null;
    }) => {
      setStatus(data.status);
      setProgress(data.progress);
      setError(data.error);
      if (data.job_state !== undefined) setJobState(data.job_state);
      applyStages(data.stage_states);
      setProject((current) =>
        current
          ? {
              ...current,
              status: data.status as Project["status"],
              progress: data.progress,
              current_stage: data.current_stage ?? current.current_stage,
              stage_states: data.stage_states,
              error: data.error,
              duration: data.duration || current.duration,
            }
          : current
      );
      if (terminalStatuses.includes(data.status)) {
        stopAll();
        if (data.status === "ready" && !redirected.current) {
          redirected.current = true;
          setRedirecting(true);
          toast("success", "ដំណើរការបានបញ្ចប់! បន្តទៅជ្រើសសំឡេងតួអង្គ។", "រួចរាល់");
          redirectTimer = window.setTimeout(() => {
            router.push(`/projects/${id}/casting`);
          }, 1700);
        }
      }
    };

    const poll = async () => {
      try {
        const payload = await api.getProject(id);
        if (!alive) return;
        setProject(payload.project);
        setCounts({
          sentence_count: payload.sentence_count ?? payload.project.sentence_count ?? null,
          speaker_count: payload.speaker_count ?? payload.project.speaker_count ?? null,
          translated_count: payload.translated_count ?? payload.project.translated_count ?? null,
          total_sentences: payload.total_sentences ?? payload.project.total_sentences ?? null,
        });
        applyData({ ...payload.project, job_state: payload.job_state });
      } catch {
        if (alive) setConnection("polling");
      }
    };

    const startPolling = () => {
      stopPolling();
      if (!alive) return;
      setConnection("polling");
      poll();
      pollTimer = window.setInterval(poll, 2000);
    };

    const connect = () => {
      if (!alive) return;
      // F18a: dead ternary simplified — both branches were "reconnecting".
      setConnection("reconnecting");
      es = new EventSource(api.eventsUrl(id));
      es.onopen = () => {
        if (!alive) return;
        if (stableTimer) window.clearTimeout(stableTimer);
        stableTimer = window.setTimeout(() => {
          attempt = 0;
          stableTimer = undefined;
        }, 15000);
        setConnection("live");
        setLive(true);
        stopPolling();
      };
      es.onmessage = (event) => {
        if (!alive) return;
        try {
          applyData(JSON.parse(event.data));
        } catch {
          /* ignore malformed frames */
        }
      };
      es.onerror = () => {
        if (!alive) return;
        if (stableTimer) window.clearTimeout(stableTimer);
        stableTimer = undefined;
        setLive(false);
        es?.close();
        es = null;
        attempt += 1;
        if (attempt <= 3) {
          setConnection("reconnecting");
          reconnectTimer = window.setTimeout(connect, Math.min(8000, 700 * 2 ** attempt));
        } else {
          startPolling();
        }
      };
    };

    api
      .getProject(id)
      .then((payload) => {
        if (!alive) return;
        setProject(payload.project);
        setCounts({
          sentence_count: payload.sentence_count ?? payload.project.sentence_count ?? null,
          speaker_count: payload.speaker_count ?? payload.project.speaker_count ?? null,
          translated_count: payload.translated_count ?? payload.project.translated_count ?? null,
          total_sentences: payload.total_sentences ?? payload.project.total_sentences ?? null,
        });
        applyData({ ...payload.project, job_state: payload.job_state });
        if (!terminalStatuses.includes(payload.project.status)) connect();
      })
      .catch((err) => {
        if (alive) {
          setError(err instanceof Error ? err.message : "រកមិនឃើញគម្រោង");
          connect();
        }
      });

    startedAt.current = Date.now();

    return () => {
      alive = false;
      if (redirectTimer) window.clearTimeout(redirectTimer);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      stopPolling();
      es?.close();
    };
  }, [id, applyStages, router, toast]);

  const displayStages = useMemo<StageState[]>(() => {
    // P6: backend job_state.stages is the source of truth (all 11, with
    // real status + elapsed time). Then the SSE stage list, then the
    // local 11-stage fallback (FALLBACK_META lacks "verify").
    const fromJob = jobStagesToStageStates(jobState);
    if (fromJob) return fromJob;
    if (stages.length) return stages;
    return fallbackStages11();
  }, [stages, jobState]);

  const currentStage =
    displayStages.find((stage) => stage.key === project?.current_stage) ||
    displayStages.find((stage) => stage.status === "running") ||
    displayStages.find((stage) => stage.status === "error") ||
    displayStages.find((stage) => stage.status === "pending") ||
    displayStages[displayStages.length - 1];
  const cooldownSeconds = jobState?.retry_at
    ? Math.max(0, Math.ceil(jobState.retry_at - clockNow / 1000))
    : 0;

  // ---- P3: exactly ONE error state, from job_state.error_code ----
  // Legacy payloads have no error_code: only the old "LLM_QUOTA" marker
  // maps to RATE_LIMITED. Nothing else is guessed — no error_code means
  // the old fallback UI below, never two messages at once.
  const errorCode: JobErrorCode | null =
    jobState?.error_code ?? (jobState?.error === "LLM_QUOTA" ? "RATE_LIMITED" : null);
  const singleError = useMemo(() => {
    if (!errorCode) return null;
    const copy: Record<
      JobErrorCode,
      { title: string; message: string; action: "key" | "model" | "resume-now" | "retry" }
    > = {
      MISSING_KEY: { title: t("processing", "errorMissingKeyTitle"), message: jobState?.error_message_km || t("processing", "errorMissingKey"), action: "key" },
      INVALID_KEY: { title: t("processing", "errorInvalidKeyTitle"), message: jobState?.error_message_km || t("processing", "errorInvalidKey"), action: "key" },
      RATE_LIMITED: { title: t("processing", "errorRateLimitedTitle"), message: jobState?.error_message_km || t("processing", "errorRateLimited"), action: "resume-now" },
      QUOTA_EXHAUSTED: { title: t("processing", "errorQuotaTitle"), message: jobState?.error_message_km || t("processing", "errorQuota"), action: "resume-now" },
      NETWORK_ERROR: { title: t("processing", "errorNetworkTitle"), message: jobState?.error_message_km || t("processing", "errorNetwork"), action: "retry" },
      MODEL_ERROR: { title: t("processing", "errorModelTitle"), message: jobState?.error_message_km || t("processing", "errorModel"), action: "model" },
      UNKNOWN: { title: t("processing", "errorUnknownTitle"), message: jobState?.error_message_km || t("processing", "errorUnknown"), action: "retry" },
    };
    return { code: errorCode, ...copy[errorCode] };
  }, [errorCode, jobState?.error_message_km]);
  const isRateLimited = errorCode === "RATE_LIMITED" || errorCode === "QUOTA_EXHAUSTED";

  // ---- P6/P7: ring + device + realtime factor + ETA, all from job_state ----
  const overallPct = jobState?.overall_pct ?? progress;
  const deviceLabel =
    jobState?.device === "cuda"
      ? t("processing", "deviceGpu")
      : jobState?.device === "cpu"
        ? t("processing", "deviceCpu")
        : null;
  const realtimeFactorText =
    jobState?.realtime_factor != null
      ? `x${jobState.realtime_factor.toFixed(1)} ${t("processing", "realtimeFactor")}`
      : null;
  const currentStageLabelKm =
    (jobState?.current_stage_key &&
      displayStages.find((stage) => stage.key === jobState.current_stage_key)?.label) ||
    currentStage?.label ||
    "កំពុងដំណើរការ";
  const elapsedByKey = useMemo(() => {
    const map = new Map<string, number>();
    jobState?.stages?.forEach((stage) => {
      if (stage.elapsed_seconds != null) map.set(stage.key, stage.elapsed_seconds);
    });
    timings.forEach((timing) => {
      if (!map.has(timing.stage)) map.set(timing.stage, timing.duration_seconds);
    });
    return map;
  }, [jobState, timings]);
  const stageStatusKm = (stageStatus: StageState["status"]) =>
    stageStatus === "done"
      ? t("processing", "stageDone")
      : stageStatus === "running"
        ? t("processing", "stageRunning")
        : stageStatus === "error"
          ? t("processing", "stageFailed")
          : stageStatus === "paused"
            ? t("processing", "stagePaused")
            : t("processing", "stageWaiting");

  // ---- P5: real sentence counts — never "—" after STT ----
  const totalSentences =
    counts.total_sentences ?? project?.total_sentences ?? counts.sentence_count ?? project?.sentence_count ?? null;
  const translatedCount = counts.translated_count ?? project?.translated_count ?? null;
  const speakerCount = counts.speaker_count ?? project?.speaker_count ?? null;
  const sttDone =
    displayStages.find((stage) => stage.key === "stt")?.status === "done" ||
    (translatedCount != null && translatedCount > 0) ||
    (totalSentences != null && totalSentences > 0);
  const sentenceStatValue =
    totalSentences != null && totalSentences > 0
      ? `${(translatedCount ?? 0).toLocaleString("en-US")} / ${totalSentences.toLocaleString("en-US")}`
      : sttDone
        ? `${(translatedCount ?? 0).toLocaleString("en-US")}`
        : t("processing", "waitingSentences");
  const speakerStatSub = speakerCount != null ? `${t("processing", "speakers")} ${speakerCount}` : undefined;

  // ---- P4: auto-resume once, when the backend retry_at countdown hits 0 ----
  // The countdown is derived from job_state.retry_at (epoch) on every
  // render, so a refresh keeps the same remaining time — there is no
  // client-only timer to reset.
  useEffect(() => {
    if (
      prevCooldown.current > 0 &&
      cooldownSeconds === 0 &&
      isRateLimited &&
      (status === "paused" || status === "failed") &&
      jobState?.retry_at != null &&
      autoResumedFor.current !== jobState.retry_at
    ) {
      autoResumedFor.current = jobState.retry_at;
      void api
        .resumeProject(id)
        .then(() => window.location.reload())
        .catch(() => {
          autoResumedFor.current = null;
        });
    }
    prevCooldown.current = cooldownSeconds;
  }, [cooldownSeconds, isRateLimited, status, id, jobState?.retry_at]);

  // ---- P10: notification + beep, only if the user enabled them ----
  useEffect(() => {
    try {
      setNotifyOn(notifyPermission() === "granted");
    } catch {
      /* notifications unavailable — stay silent */
    }
  }, []);
  useEffect(() => {
    if (!notifyOn) return;
    if ((status === "ready" || status === "exported") && notifiedFor.current !== "done") {
      notifiedFor.current = "done";
      notifyJobEvent("done", t("processing", "jobDone"), t("processing", "jobDoneBody"));
    } else if (
      (status === "failed" || (status === "paused" && jobState?.needs_attention)) &&
      notifiedFor.current !== "attention"
    ) {
      notifiedFor.current = "attention";
      notifyJobEvent("attention", t("processing", "jobAttention"), t("processing", "jobAttentionBody"));
    }
  }, [status, notifyOn, jobState?.needs_attention]);

  const completed = displayStages.filter((stage) => stage.status === "done").length;
  // Real sentence count: prefer a segments array on the project payload,
  // else the item total of the transcription/segmentation stage, else "—".
  const segmentCount = useMemo(() => {
    const fromProject = (project as unknown as { segments?: unknown[] } | null)?.segments;
    if (Array.isArray(fromProject)) return fromProject.length;
    const counted = displayStages.find((stage) => /transcri|segment|translate/i.test(stage.key));
    if (counted?.items_total != null) return counted.items_total;
    return null;
  }, [project, displayStages]);
  const duration = project?.duration || 0;
  const isFailed = status === "failed";
  const isCancelled = status === "cancelled";
  const isPaused = status === "paused";
  const isReady = status === "ready";
  const isDone = isReady || status === "exported";
  const isTerminal = isDone || isFailed || isCancelled || isPaused;
  const showReconnecting = !live && !isTerminal;
  const guide = khmerError(error, id);
  const ringTone = isFailed
    ? "#fb7185"
    : isCancelled || isPaused
      ? "#fbbf24"
      : isDone
        ? "#34d399"
        : "#22d3ee";

  const cancel = async () => {
    setCancelling(true);
    try {
      await api.cancelProject(id);
      toast("info", "បានបោះបង់ដំណើរការ", "បានបញ្ឈប់");
      router.push("/projects");
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចបោះបង់បានទេ");
      setCancelling(false);
    }
  };

  const retry = async () => {
    setRetrying(true);
    setError(null);
    redirected.current = false;
    try {
      await api.resumeProject(id);
      toast("info", "កំពុងបន្តពីជំហានដែលបានរក្សាទុក…", "ព្យាយាមម្តងទៀត");
      window.location.reload();
    } catch (err) {
      const message = err instanceof Error ? err.message : "មិនអាចចាប់ផ្តើមឡើងវិញបានទេ";
      toast("error", message, "ត្រូវការដោះស្រាយមុននឹងបន្ត");
      setRetrying(false);
    }
  };

  const resume = async () => {
    setResuming(true);
    setError(null);
    redirected.current = false;
    try {
      await api.resumeProject(id);
      toast("info", "កំពុងបន្តពីជំហានដែលបានរក្សាទុក…", "បន្តដំណើរការ");
      window.location.reload();
    } catch (err) {
      toast(
        "error",
        err instanceof Error ? err.message : "មិនអាចបន្តបានទេ",
        "មិនអាចបន្តដំណើរការបាន",
        {
          action: { label: "បើកការកំណត់", onClick: () => router.push("/settings?setup=1") },
          details: error || undefined,
        }
      );
      setResuming(false);
    }
  };

  // P6: retry one failed stage only.
  const retryOneStage = async (stageKey: string) => {
    setRetryingStage(stageKey);
    try {
      await api.retryStage(id, stageKey);
      toast("info", t("processing", "stageRetried"), "ព្យាយាមម្តងទៀត");
      window.location.reload();
    } catch (err) {
      toast("error", err instanceof Error ? err.message : t("processing", "stageRetryFailed"));
      setRetryingStage(null);
    }
  };

  // P10: download the backend job log as a .txt file.
  const downloadLog = async () => {
    setDownloadingLog(true);
    try {
      const blob = await api.downloadProjectLogs(id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `camdub-${id}-log.txt`;
      anchor.click();
      URL.revokeObjectURL(url);
      toast("success", t("processing", "logDownloaded"), "រួចរាល់");
    } catch (err) {
      toast("error", err instanceof Error ? err.message : t("processing", "logDownloadFailed"));
    } finally {
      setDownloadingLog(false);
    }
  };

  // P10: notifications are only requested after this user gesture.
  const toggleNotify = async () => {
    if (notifyOn) {
      setNotifyOn(false);
      return;
    }
    const permission = await requestNotifyPermission();
    if (permission === "granted") {
      setNotifyOn(true);
      playBeep();
      toast("success", t("processing", "notifyOn"), "រួចរាល់");
    } else {
      toast("info", t("processing", "notifyDenied"));
    }
  };

  // P3: the ONE error card for the current error_code. One message, one
  // primary action — key/rate-limit messages are never shown together.
  const renderSingleError = () => {
    if (!singleError) return null;
    return (
      <div className="mt-1.5">
        <p className="font-khmer text-[13px] leading-[1.7] text-amber-100/80">{singleError.message}</p>
        {isRateLimited && cooldownSeconds > 0 ? (
          <p className="mt-2 font-khmer text-[12px] leading-[1.7] text-amber-200/80">
            {t("processing", "autoResumeIn")} {formatTime(cooldownSeconds)}
          </p>
        ) : null}
        <div className="mt-2.5 flex flex-wrap gap-2">
          {singleError.action === "key" ? (
            <Link href="/settings?setup=1#ai-provider" className="btn btn-primary btn-sm">
              <span className="font-khmer">{t("processing", "checkKey")}</span>
            </Link>
          ) : singleError.action === "model" ? (
            <Link href="/settings?setup=1#ai-provider" className="btn btn-primary btn-sm">
              <span className="font-khmer">{t("processing", "checkModelInSettings")}</span>
            </Link>
          ) : singleError.action === "resume-now" ? (
            <button onClick={resume} disabled={resuming} className="btn btn-primary btn-sm">
              {resuming ? <Loader2 size={13} className="animate-spin" /> : <ArrowRight size={13} />}
              <span className="font-khmer">{t("processing", "resumeNow")}</span>
            </button>
          ) : (
            <button onClick={retry} disabled={retrying} className="btn btn-primary btn-sm">
              {retrying ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />}
              <span className="font-khmer">{t("processing", "retry")}</span>
            </button>
          )}
        </div>
        <button
          onClick={() => setShowTech((value) => !value)}
          className="mt-2 text-[11.5px] text-white/40 underline-offset-2 hover:text-white/70 hover:underline"
        >
          {showTech ? t("processing", "hideTechInfo") : t("processing", "techInfo")}
        </button>
        {showTech ? (
          <div className="mt-2 rounded-lg bg-black/40 p-2.5 text-[11px] leading-[1.7] text-white/50">
            <div>{t("processing", "provider")}: {jobState?.provider ?? "—"}</div>
            <div>{t("processing", "httpStatus")}: {jobState?.http_status ?? "—"}</div>
            <div>{t("processing", "lastError")}: {jobState?.last_error ?? error ?? "—"}</div>
            <div>{t("processing", "retryCount")}: {jobState?.retry_count ?? 0}</div>
          </div>
        ) : null}
      </div>
    );
  };

  const detectedLanguage = useMemo(() => {
    const raw = project?.detected_language;
    if (!raw) return null;
    try {
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }, [project?.detected_language]);
  const needsLanguage =
    isPaused && Boolean(detectedLanguage) && !project?.language_confirmed;

  const confirmLanguage = async (language: string) => {
    setConfirming(language);
    try {
      await api.confirmLanguage(id, language);
      toast("info", "បានបញ្ជាក់ភាសា — កំពុងបន្តដំណើរការ", "បន្ត");
      window.location.reload();
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចបញ្ជាក់ភាសាបានទេ");
      setConfirming(null);
    }
  };

  const copyLog = async () => {
    try {
      await navigator.clipboard.writeText(error || "");
      toast("success", "បានចម្លង log", "រួចរាល់");
    } catch {
      toast("error", "មិនអាចចម្លងបានទេ");
    }
  };

  const ringSize = 176;
  const radius = 74;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (Math.min(100, overallPct) / 100) * circumference;

  return (
    <div className="page-enter">
      <PageHeader
        eyebrow="ដំណើរការ"
        title={project?.title || "កំពុងដំណើរការ"}
        description="AI កំពុងទាញសំឡេង ស្តាប់ភាសាចិន បកប្រែ និងបង្កើតសំឡេងខ្មែរ។ អ្នកអាចបិទ browser ហើយត្រឡប់មកវិញបាន។"
        actions={
          <>
            <Link href="/projects" className="btn btn-ghost btn-sm">
              <ArrowLeft size={13} />
              <span className="font-khmer">ត្រឡប់</span>
            </Link>
            <button onClick={downloadLog} disabled={downloadingLog} className="btn btn-ghost btn-sm">
              {downloadingLog ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
              <span className="font-khmer">{t("processing", "downloadLog")}</span>
            </button>
            <button onClick={toggleNotify} className="btn btn-ghost btn-sm">
              {notifyOn ? <Bell size={13} /> : <BellOff size={13} />}
              <span className="font-khmer">{notifyOn ? t("processing", "notifyOff") : t("processing", "notifyOn")}</span>
            </button>
            <StatusBadge status={status} />
          </>
        }
      />

      <div className="grid gap-6 xl:grid-cols-[1.5fr_1fr]">
        <div className="panel overflow-hidden">
          <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-4">
            <div className="flex items-center gap-2.5">
              <div className="grid h-8 w-8 place-items-center rounded-xl border border-emerald-400/25 bg-emerald-400/10 text-emerald-300">
                <Cpu size={15} />
              </div>
              <div>
                <div className="font-khmer text-[13px] font-medium leading-[1.7] text-white/85">{t("processing", "steps")}</div>
                <div className="font-khmer text-[12.5px] leading-[1.7] text-white/55">
                  {t("processing", "stage")} {completed}/{displayStages.length}
                </div>
              </div>
            </div>
            <div
              className={cn(
                "chip text-[11px]",
                live
                  ? "chip-jade"
                  : isFailed
                    ? "chip-rose"
                    : isCancelled || isPaused
                      ? "chip-gold"
                    : isDone
                      ? "chip-jade"
                      : showReconnecting
                        ? "chip-gold"
                        : "chip-rose"
              )}
            >
              {live ? <Wifi size={11} /> : <WifiOff size={11} />}
              {live
                ? "ផ្ទាល់"
                : isFailed
                  ? "បរាជ័យ"
                  : isDone
                    ? "បានបញ្ចប់"
                    : showReconnecting
                      ? connection === "polling"
                        ? "សាកសួរ"
                        : "កំពុងភ្ជាប់ឡើងវិញ"
                      : "ផ្អាក"}
            </div>
          </div>

          <div className="relative p-5">
            <div className="absolute bottom-8 left-[40px] top-8 w-px bg-gradient-to-b from-emerald-400/25 via-white/10 to-transparent" />
            <div className="space-y-2.5">
              {displayStages.map((stage, index) => {
                const running = stage.status === "running";
                const done = stage.status === "done";
                const pausedStage = stage.status === "paused";
                const failed = stage.status === "error" || (stage.status as string) === "failed";
                return (
                  <div
                    key={stage.key}
                    className={cn(
                      "relative flex items-center gap-3 rounded-2xl border px-3 py-3 transition-all duration-300",
                      running
                        ? "border-cyan-400/25 bg-cyan-400/[0.055] shadow-[0_0_40px_-20px_rgba(34,211,238,0.5)]"
                        : done
                          ? "border-white/[0.05] bg-white/[0.015]"
                          : failed
                            ? "border-rose-400/25 bg-rose-400/[0.05]"
                            : pausedStage
                              ? "border-amber-400/25 bg-amber-400/[0.05]"
                              : "border-transparent"
                    )}
                  >
                    <span className="relative z-10 grid h-7 w-7 shrink-0 place-items-center rounded-full border border-white/10 bg-[#0b0f14]">
                      {done ? (
                        <CheckCircle2 size={15} className="text-emerald-400" />
                      ) : running ? (
                        <Loader2 size={15} className="animate-spin text-cyan-300" />
                      ) : failed ? (
                        <TriangleAlert size={14} className="text-rose-400" />
                      ) : pausedStage ? (
                        <Pause size={14} className="text-amber-300" />
                      ) : (
                        <Circle size={12} className="text-white/20" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cn(
                            "font-khmer text-[14px]",
                            done || running ? "text-white/90" : "text-white/45"
                          )}
                        >
                          {stage.label}
                        </span>
                        <span className="text-[12px] text-white/45">
                          {stage.label_en}
                        </span>
                        {stage.device ? (
                          <span className="rounded-full border border-cyan-400/25 bg-cyan-400/10 px-2 py-0.5 text-[10px] font-medium text-cyan-200/80">
                            {stage.device}
                          </span>
                        ) : null}
                        {running && (
                          <span className="ml-auto text-[12px] font-semibold text-cyan-300">
                            {Math.round(stage.pct)}%
                          </span>
                        )}
                      </div>
                      {(running || done || failed) && (
                        <div className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-white/[0.06]">
                          <div
                            className={cn(
                              "h-full rounded-full transition-all duration-500",
                              done
                                ? "bg-emerald-400/60"
                                : failed
                                  ? "bg-rose-400/80"
                                  : "bg-gradient-to-r from-cyan-400 to-emerald-400"
                            )}
                            style={{ width: `${done ? 100 : Math.max(3, stage.pct)}%` }}
                          />
                        </div>
                      )}
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-khmer text-[10.5px] leading-[1.6] text-white/45">
                        <span>{stageStatusKm(stage.status)}</span>
                        {elapsedByKey.get(stage.key) != null ? (
                          <span>· {t("processing", "elapsed")} {formatTime(elapsedByKey.get(stage.key) ?? 0)}</span>
                        ) : null}
                        {running && realtimeFactorText ? <span>· {realtimeFactorText}</span> : null}
                        {running && stage.eta_seconds != null ? (
                          <span>· {t("processing", "etaStage")} {formatTime(stage.eta_seconds)}</span>
                        ) : null}
                        {stage.substage ? <span>· {stage.substage}</span> : null}
                        {running && stage.items_total != null ? (
                          <span>· {stage.items_done || 0}/{stage.items_total} ធាតុ</span>
                        ) : null}
                      </div>
                      {failed ? (
                        <button
                          onClick={() => void retryOneStage(stage.key)}
                          disabled={retryingStage === stage.key}
                          className="btn btn-soft btn-sm mt-2"
                        >
                          {retryingStage === stage.key ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : (
                            <RotateCcw size={13} />
                          )}
                          <span className="font-khmer">{t("processing", "retryStage")}</span>
                        </button>
                      ) : null}
                    </div>
                    <span className="hidden w-6 shrink-0 text-right text-[12px] tabular-nums text-white/50 sm:block">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-5">
          <div className="panel relative overflow-hidden p-5">
            <div className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full bg-emerald-400/10 blur-3xl" />
            <div className="flex items-center justify-between">
              <span className="eyebrow text-[11px]">{t("processing", "overallProgress")}</span>
              <span className="chip chip-aqua text-[11px]">
                <Clock3 size={10} />
                {isDone
                  ? "រួចរាល់"
                  : isPaused
                    ? "ផ្អាក"
                    : isTerminal
                      ? "—"
                      : currentStage?.eta_seconds != null
                        ? formatTime(currentStage.eta_seconds)
                        : currentStage?.items_total
                          ? "គណនាពេលវេលា…"
                          : estimateRemaining(progress, startedAt.current)}
              </span>
            </div>

            <div className="relative mx-auto mt-3 flex w-full max-w-[230px] items-center justify-center overflow-visible pt-4">
              <svg width={ringSize} height={ringSize} className="-rotate-90 overflow-visible">
                <circle
                  cx={ringSize / 2}
                  cy={ringSize / 2}
                  r={radius}
                  fill="none"
                  stroke="rgba(255,255,255,0.06)"
                  strokeWidth="10"
                />
                <circle
                  cx={ringSize / 2}
                  cy={ringSize / 2}
                  r={radius}
                  fill="none"
                  stroke={ringTone}
                  strokeWidth="10"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={offset}
                  className="transition-all duration-700 ease-out"
                  style={{ filter: `drop-shadow(0 0 10px ${ringTone}88)` }}
                />
                <defs>
                  <linearGradient id="progressGradient" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#34d399" />
                    <stop offset="60%" stopColor="#22d3ee" />
                    <stop offset="100%" stopColor="#fbbf24" />
                  </linearGradient>
                </defs>
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <div className="text-[38px] font-semibold leading-none text-white">
                  {Math.round(overallPct)}
                  <span className="ml-0.5 text-[16px] text-white/35">%</span>
                </div>
                <div className="mt-2 font-khmer text-[12px] leading-[1.7] text-white/40">
                  {isFailed
                    ? "មានបញ្ហា"
                    : isCancelled
                      ? "បានបោះបង់"
                      : isPaused
                        ? "ផ្អាក"
                        : isDone
                          ? "បានបញ្ចប់"
                          : currentStageLabelKm}
                </div>
                {(isDone || redirecting) && (
                  <div className="mt-2 flex items-center gap-1 text-[11.5px] text-emerald-300">
                    <Sparkles size={11} /> ត្រៀមជ្រើសសំឡេង
                  </div>
                )}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-2">
              {[
                { label: t("processing", "sentences"), value: sentenceStatValue, sub: speakerStatSub },
                { label: t("processing", "duration"), value: duration ? formatTime(duration) : "—", sub: undefined },
                { label: t("processing", "stage"), value: `${completed}/${displayStages.length}`, sub: undefined },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rounded-xl border border-white/[0.06] bg-black/20 px-2 py-2.5 text-center"
                >
                  <div className="text-[14px] font-semibold leading-[1.5] text-white/85">{item.value}</div>
                  <div className="mt-0.5 font-khmer text-[11px] leading-[1.6] text-white/30">{item.label}</div>
                  {item.sub ? (
                    <div className="font-khmer text-[11px] leading-[1.6] text-white/30">{item.sub}</div>
                  ) : null}
                </div>
              ))}
            </div>

            <div className="mt-4 rounded-xl border border-white/[0.06] bg-black/20 p-3">
              <div className="flex items-center justify-between">
                <span className="font-khmer text-[12px] leading-[1.7] text-white/65">{t("processing", "timeReport")}</span>
                <span className="font-khmer text-[11px] text-white/35">
                  {project?.speed_preset === "fast" ? "លឿន" : project?.speed_preset === "quality" ? "គុណភាពខ្ពស់" : "ធម្មតា"}
                </span>
              </div>
              {project?.speed_preset === "fast" && (
                <p className="mt-1 font-khmer text-[11px] leading-[1.7] text-amber-100/60">{t("processing", "fastModeNote")}</p>
              )}
              {deviceLabel || jobState?.eta_seconds != null ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {deviceLabel ? (
                    <span className="rounded-full border border-cyan-400/25 bg-cyan-400/10 px-2 py-0.5 text-[10px] font-medium text-cyan-200/80">
                      {deviceLabel}
                    </span>
                  ) : null}
                  {jobState?.eta_seconds != null ? (
                    <span className="font-khmer text-[11px] leading-[1.7] text-white/50">
                      {t("processing", "etaOverall")}: {formatTime(jobState.eta_seconds)}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {timings.length ? (
                <div className="mt-2 space-y-1.5">
                  {[...timings].sort((a, b) => b.duration_seconds - a.duration_seconds).slice(0, 4).map((item) => {
                    const stage = displayStages.find((entry) => entry.key === item.stage);
                    return <div key={`${item.stage}-${item.started_at}`} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate font-khmer text-white/50">{stage?.label_en || item.stage}</span>
                      <span className="shrink-0 tabular-nums text-white/70">{formatTime(item.duration_seconds)}{realtimeFactorText ? ` · ${realtimeFactorText}` : ""}</span>
                    </div>;
                  })}
                </div>
              ) : <p className="mt-1 font-khmer text-[11px] text-white/35">ពេលវេលានឹងបង្ហាញក្រោយបញ្ចប់ជំហាននីមួយៗ។</p>}
            </div>

            {isPaused && (
              <div className="mt-4 rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-3.5 py-3">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-amber-200">
                  <TriangleAlert size={13} />
                  {singleError
                    ? singleError.title
                    : needsLanguage
                      ? "បញ្ជាក់ភាសាមុនពេលស្តាប់សំឡេង"
                      : `ផ្អាកនៅជំហាន ${currentStage?.label || "បច្ចុប្បន្ន"}`}
                </div>
                {needsLanguage ? (
                  <>
                    <p className="mt-1.5 font-khmer text-[13px] leading-relaxed text-amber-100/80">
                      បានរកឃើញភាសា{" "}
                      <strong>
                        {(
                          FALLBACK_META.languages.find(
                            (item) => item.id === (detectedLanguage?.lang || "")
                          )?.label || detectedLanguage?.lang
                        ) as string}
                      </strong>{" "}
                      ({Math.round((Number(detectedLanguage?.confidence) || 0) * 100)}%)
                      {detectedLanguage?.mixed ? " · ភាសាលាយ" : ""}។ សូមជ្រើសភាសាត្រឹមត្រូវ
                      រួចបន្ត។
                    </p>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {FALLBACK_META.languages
                        .filter((item) => item.id !== "auto")
                        .map((item) => (
                          <button
                            key={item.id}
                            onClick={() => confirmLanguage(item.id)}
                            disabled={Boolean(confirming)}
                            className={cn(
                              "btn btn-sm",
                              item.id === detectedLanguage?.lang
                                ? "btn-primary"
                                : "btn-soft"
                            )}
                          >
                            {confirming === item.id && (
                              <Loader2 size={13} className="animate-spin" />
                            )}
                            <span className="font-khmer">{item.label}</span>
                          </button>
                        ))}
                    </div>
                  </>
                ) : singleError ? (
                  renderSingleError()
                ) : (
                  <>
                    <p className="mt-1.5 font-khmer text-[13px] leading-[1.7] text-amber-100/80">
                      {error || t("processing", "errorMissingKey")}
                    </p>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <Link href="/settings?setup=1#ai-provider" className="btn btn-soft btn-sm">
                        <RotateCcw size={13} />
                        <span className="font-khmer">{t("processing", "checkKey")}</span>
                      </Link>
                      <button onClick={resume} disabled={resuming} className="btn btn-primary btn-sm">
                        {resuming ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <ArrowRight size={13} />
                        )}
                        <span className="font-khmer">{t("processing", "resumeFromCurrent")}</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {(isFailed || isCancelled) && singleError && (
              <div className="mt-4 rounded-xl border border-rose-400/25 bg-rose-400/[0.06] px-3.5 py-3">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-rose-300">
                  <TriangleAlert size={13} />
                  {singleError.title}
                </div>
                {renderSingleError()}
              </div>
            )}

            {(isFailed || isCancelled) && error && !singleError && (
              <div className="mt-4 rounded-xl border border-rose-400/25 bg-rose-400/[0.06] px-3.5 py-3">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-rose-300">
                  <TriangleAlert size={13} />
                  {guide.title}
                </div>
                <p className="mt-1.5 font-khmer text-[13px] leading-relaxed text-rose-100/80">
                  {guide.cause}
                </p>
                <ol className="mt-2 space-y-1 pl-5 font-khmer text-[12.5px] leading-relaxed text-white/65">
                  {guide.steps.map((step) => (
                    <li key={step} className="list-decimal">{step}</li>
                  ))}
                </ol>
                {guide.href && <Link href={guide.href} className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-cyan-300/20 bg-cyan-300/[0.06] px-3 py-2 font-khmer text-[12px] text-cyan-100/80 hover:bg-cyan-300/[0.1]">{guide.hrefLabel || "បើកការកំណត់ថតបណ្ដោះអាសន្ន"} <ArrowRight size={13} /></Link>}
                {guide.cmd ? (
                  <div className="mt-2 flex items-center gap-2 rounded-lg bg-black/30 px-2.5 py-1.5">
                    <code className="min-w-0 flex-1 truncate text-[12px] text-cyan-200">{guide.cmd}</code>
                    <button
                      onClick={() => navigator.clipboard?.writeText(guide.cmd || "")}
                      className="text-[11px] text-white/45 hover:text-cyan-200"
                    >
                      ចម្លង
                    </button>
                  </div>
                ) : null}
                <button
                  onClick={() => setShowLog((value) => !value)}
                  className="mt-2 text-[11.5px] text-white/40 underline-offset-2 hover:text-white/70 hover:underline"
                >
                  {showLog ? "បិទព័ត៌មានបច្ចេកទេស" : "ព័ត៌មានបច្ចេកទេស"}
                </button>
                {showLog ? (
                  <div className="mt-2">
                    <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded-lg bg-black/40 p-2.5 text-[11px] leading-relaxed text-white/50">
                      {error}
                    </pre>
                    <button onClick={copyLog} className="mt-1.5 text-[11.5px] text-cyan-300 hover:text-cyan-200">
                      ចម្លង log
                    </button>
                  </div>
                ) : null}
              </div>
            )}

            <div className="mt-4 flex flex-col gap-2">
              {isDone ? (
                <Link href={`/projects/${id}/casting`} className="btn btn-primary w-full">
                  <Sparkles size={15} />
                  <span className="font-khmer">បន្តទៅជ្រើសសំឡេង</span>
                  <ArrowRight size={14} />
                </Link>
              ) : isPaused && needsLanguage ? (
                <div className="rounded-xl border border-amber-400/20 bg-amber-400/[0.05] px-3 py-2.5 text-center font-khmer text-[12.5px] text-amber-100/80">
                  សូមជ្រើសភាសាខាងលើ ដើម្បីបន្ត
                </div>
              ) : isPaused && singleError ? (
                <div className="rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2.5 text-center font-khmer text-[12.5px] leading-[1.7] text-white/50">
                  {t("processing", "useErrorBoxAction")}
                </div>
              ) : isPaused ? (
                <button onClick={resume} disabled={resuming} className="btn btn-primary w-full">
                  {resuming ? (
                    <Loader2 size={15} className="animate-spin" />
                  ) : (
                    <ArrowRight size={15} />
                  )}
                  <span className="font-khmer">{t("processing", "resumeFromCurrent")}</span>
                </button>
              ) : isFailed || isCancelled ? (
                <button onClick={retry} disabled={retrying} className="btn btn-primary w-full">
                  {retrying ? (
                    <Loader2 size={15} className="animate-spin" />
                  ) : (
                    <RotateCcw size={15} />
                  )}
                  <span className="font-khmer">ព្យាយាមម្តងទៀត</span>
                </button>
              ) : (
                <button onClick={cancel} disabled={cancelling} className="btn btn-danger w-full">
                  {cancelling ? (
                    <Loader2 size={15} className="animate-spin" />
                  ) : (
                    <Square size={13} />
                  )}
                  <span className="font-khmer">បោះបង់ដំណើរការ</span>
                </button>
              )}
              <Link href="/projects" className="btn btn-ghost w-full">
                <ArrowLeft size={14} />
                <span className="font-khmer">ត្រឡប់ទៅគម្រោង</span>
              </Link>
            </div>
          </div>

          <div className="panel p-5">
            <div className="flex items-center gap-2">
              <div className="grid h-8 w-8 place-items-center rounded-xl border border-white/[0.07] bg-white/[0.03] text-white/50">
                <Sparkles size={14} />
              </div>
              <div>
                <div className="font-khmer text-[12.5px] font-medium text-white/80">ដំបូន្មាន</div>
                <div className="text-[11.5px] text-white/30">អ្នកអាចបន្តការងារផ្សេង</div>
              </div>
            </div>
            <p className="mt-3 font-khmer text-[11.5px] leading-[1.7] text-white/40">
              {t("processing", "jobRunsOnBackend")}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
