"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Circle,
  Clock3,
  Cpu,
  Loader2,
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
import type { JobState, Project, StageState, StageTiming } from "@/lib/types";
import { cn, estimateRemaining, formatTime } from "@/lib/utils";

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
  const [confirming, setConfirming] = useState<string | null>(null);
  const startedAt = useRef(Date.now());
  const redirected = useRef(false);
  const [redirecting, setRedirecting] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!id) return;
    let active = true;
    const refresh = () => api.projectTimings(id).then((result) => {
      if (active) setTimings(result.timings);
    }).catch(() => undefined);
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [id]);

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
      setConnection(attempt === 0 ? "reconnecting" : "reconnecting");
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
    if (stages.length) return stages;
    return FALLBACK_META.stages.map((stage) => ({
      key: stage.key,
      label: stage.label,
      label_en: stage.label_en,
      status: "pending" as const,
      pct: 0,
    }));
  }, [stages]);

  const currentStage =
    displayStages.find((stage) => stage.key === project?.current_stage) ||
    displayStages.find((stage) => stage.status === "running") ||
    displayStages.find((stage) => stage.status === "error") ||
    displayStages.find((stage) => stage.status === "pending") ||
    displayStages[displayStages.length - 1];
  const cooldownSeconds = jobState?.retry_at
    ? Math.max(0, Math.ceil(jobState.retry_at - clockNow / 1000))
    : 0;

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
  const offset = circumference - (Math.min(100, progress) / 100) * circumference;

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
                <div className="font-khmer text-[13px] font-medium text-white/85">ជំហានដំណើរការ</div>
                <div className="font-khmer text-[12.5px] text-white/55">
                  ជំហាន {completed}/{displayStages.length}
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
                const failed = stage.status === "error";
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
                      {running && (stage.substage || stage.items_total != null) ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-khmer text-[10.5px] text-cyan-100/50">
                          {stage.substage ? <span>{stage.substage}</span> : null}
                          {stage.items_total != null ? (
                            <span>
                              {stage.items_done || 0}/{stage.items_total} ធាតុ
                              {stage.items_per_second != null && stage.items_per_second > 0
                                ? ` · ${stage.items_per_second.toFixed(1)}/វិនាទី`
                                : ""}
                              {stage.eta_seconds != null ? ` · នៅសល់ ${formatTime(stage.eta_seconds)}` : ""}
                            </span>
                          ) : null}
                        </div>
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
              <span className="eyebrow text-[11px]">វឌ្ឍនភាពរួម</span>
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

            <div className="relative mx-auto mt-3 flex w-full max-w-[230px] items-center justify-center">
              <svg width={ringSize} height={ringSize} className="-rotate-90">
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
                  {Math.round(progress)}
                  <span className="ml-0.5 text-[16px] text-white/35">%</span>
                </div>
                <div className="mt-2 font-khmer text-[12px] text-white/40">
                  {isFailed
                    ? "មានបញ្ហា"
                    : isCancelled
                      ? "បានបោះបង់"
                      : isPaused
                        ? "ផ្អាក"
                        : isDone
                          ? "បានបញ្ចប់"
                          : currentStage?.label || "កំពុងដំណើរការ"}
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
                { label: "ប្រយោគ", value: isDone ? (segmentCount != null ? String(segmentCount) : "—") : "—" },
                { label: "រយៈពេល", value: duration ? formatTime(duration) : "—" },
                { label: "ដំណាក់កាល", value: `${completed}/${displayStages.length}` },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rounded-xl border border-white/[0.06] bg-black/20 px-2 py-2.5 text-center"
                >
                  <div className="text-[14px] font-semibold text-white/85">{item.value}</div>
                  <div className="mt-0.5 font-khmer text-[11px] text-white/30">{item.label}</div>
                </div>
              ))}
            </div>

            <div className="mt-4 rounded-xl border border-white/[0.06] bg-black/20 p-3">
              <div className="flex items-center justify-between">
                <span className="font-khmer text-[12px] text-white/65">របាយការណ៍ពេលវេលា</span>
                <span className="font-khmer text-[11px] text-white/35">
                  {project?.speed_preset === "fast" ? "លឿន" : project?.speed_preset === "quality" ? "គុណភាពខ្ពស់" : "ធម្មតា"}
                </span>
              </div>
              {project?.speed_preset === "fast" && (
                <p className="mt-1 font-khmer text-[11px] leading-relaxed text-amber-100/60">Fast mode: សំឡេងនិយាយដើមអាចនៅឮ។</p>
              )}
              {timings.length ? (
                <div className="mt-2 space-y-1.5">
                  {[...timings].sort((a, b) => b.duration_seconds - a.duration_seconds).slice(0, 4).map((item) => {
                    const stage = displayStages.find((entry) => entry.key === item.stage);
                    return <div key={`${item.stage}-${item.started_at}`} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate font-khmer text-white/50">{stage?.label_en || item.stage}</span>
                      <span className="shrink-0 tabular-nums text-white/70">{formatTime(item.duration_seconds)}{item.items_per_second ? ` · ${item.items_per_second.toFixed(1)}/s` : ""}</span>
                    </div>;
                  })}
                </div>
              ) : <p className="mt-1 font-khmer text-[11px] text-white/35">ពេលវេលានឹងបង្ហាញក្រោយបញ្ចប់ជំហាននីមួយៗ។</p>}
            </div>

            {isPaused && (
              <div className="mt-4 rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-3.5 py-3">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-amber-200">
                  <TriangleAlert size={13} />
                  {needsLanguage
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
                ) : (
                  <>
                    <p className="mt-1.5 font-khmer text-[13px] leading-relaxed text-amber-100/80">
                      {error ||
                        "ត្រូវការ API key ឬ Ollama ដើម្បីបន្ត។ ការងារដែលបានធ្វើរួចត្រូវបានរក្សាទុក។"}
                    </p>
                    {cooldownSeconds > 0 && jobState?.error === "LLM_QUOTA" && (
                      <p className="mt-2 font-khmer text-[12px] text-amber-200/80">
                        សេវា AI កំពុងសម្រាកតាមកំណត់អ្នកផ្តល់សេវា៖ {formatTime(cooldownSeconds)}។ វឌ្ឍនភាពដែលបានរក្សាទុកនឹងបន្តក្រោយពេលនេះ។
                      </p>
                    )}
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <Link href="/settings?setup=1" className="btn btn-soft btn-sm">
                        <RotateCcw size={13} />
                        <span className="font-khmer">ដាក់/ពិនិត្យ key</span>
                      </Link>
                      <button onClick={resume} disabled={resuming || cooldownSeconds > 0} className="btn btn-primary btn-sm">
                        {resuming ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <ArrowRight size={13} />
                        )}
                        <span className="font-khmer">{cooldownSeconds > 0 ? `រង់ចាំ ${formatTime(cooldownSeconds)}` : "បន្តពីជំហានបច្ចុប្បន្ន"}</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {(isFailed || isCancelled) && error && (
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
              ) : isPaused ? (
                <button onClick={resume} disabled={resuming} className="btn btn-primary w-full">
                  {resuming ? (
                    <Loader2 size={15} className="animate-spin" />
                  ) : (
                    <ArrowRight size={15} />
                  )}
                  <span className="font-khmer">បន្តពីជំហានបច្ចុប្បន្ន</span>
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
            <p className="mt-3 font-khmer text-[11.5px] leading-relaxed text-white/40">
              Job ដំណើរការនៅ backend ដោយឯករាជ្យ។ បិទ browser ហើយត្រឡប់មកវិញ
              ដើម្បីតាមដានដំណើរការបានគ្រប់ពេល។
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
