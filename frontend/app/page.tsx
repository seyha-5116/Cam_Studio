"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  AlertTriangle,
  AudioLines,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Clock,
  Cpu,
  FlaskConical,
  Gauge,
  HardDrive,
  Info,
  Languages,
  Layers,
  Link2,
  Loader2,
  Mic2,
  Play,
  Radio,
  Settings,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  Wand2,
  Zap,
  Search,
} from "lucide-react";
import { UploadDropzone, validateUploadFile } from "@/components/UploadDropzone";
import { ProjectCard } from "@/components/ProjectCard";
import { EmptyState } from "@/components/EmptyState";
import { useToast } from "@/components/ToastProvider";
import { api } from "@/lib/api";
import { FALLBACK_META } from "@/lib/meta";
import type { Estimate, Health, LanguageResult, Meta, Project, SourceMeta, StorageInfo } from "@/lib/types";
import { cleanTitle } from "@/lib/title";
import { cn } from "@/lib/utils";

type Mode = "upload" | "url" | "demo";

const MODES: { id: Mode; label: string; icon: React.ElementType; hint: string }[] = [
  { id: "upload", label: "ផ្ទុកឯកសារ", icon: UploadCloud, hint: "MP4, MOV, MKV, MP3" },
  { id: "url", label: "តំណ URL", icon: Link2, hint: "YouTube, TikTok, Bilibili" },
  { id: "demo", label: "គំរូសាកល្បង", icon: FlaskConical, hint: "សាកល្បងដោយគ្មានឯកសារ" },
];

const TEST_OPTIONS = [5, 10, 30];
const HERO_WAVEFORM = [16, 22, 14, 30, 42, 24, 18, 36, 50, 28, 20, 44, 58, 34, 24, 42, 54, 30, 18, 38, 48, 26, 16, 34, 46, 24, 16, 28, 40, 20, 14, 26, 36, 18, 12, 22, 30, 16, 12, 20];

function fmtEstimate(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} វិនាទី`;
  const m = Math.round(seconds / 60);
  if (m < 60) return `~${m} នាទី`;
  return `~${Math.floor(m / 60)} ម៉ោង ${m % 60} នាទី`;
}

const FEATURES = [
  { icon: Languages, title: "ចិន → ខ្មែរ", text: "ម៉ាន់ដារ៉ា · កាន់តូនីស" },
  { icon: Mic2, title: "សំឡេងខ្មែរ ២", text: "ពិសិដ្ឋ · ស្រីមុំ" },
  { icon: Layers, title: "១០ ជំហាន AI", text: "ដំណើរការពេញលេញ" },
  { icon: ShieldCheck, title: "រក្សាទុកក្នុងម៉ាស៊ីន", text: "ទិន្នន័យនៅជាមួយអ្នក" },
];

function fmtDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
    : `${m}:${String(sec).padStart(2, "0")}`;
}

export default function HomePage() {
  const router = useRouter();
  const { toast } = useToast();
  const [mode, setMode] = useState<Mode>("upload");
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [language, setLanguage] = useState("zh");
  const [style, setStyle] = useState("drama");
  const [meta, setMeta] = useState<Meta>(FALLBACK_META);
  const [projects, setProjects] = useState<Project[]>([]);
  const [creating, setCreating] = useState(false);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [offline, setOffline] = useState(false);
  const [health, setHealth] = useState<Health | null>(null);
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const [preview, setPreview] = useState<SourceMeta | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [rights, setRights] = useState(false);
  const [originalTitle, setOriginalTitle] = useState("");
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [estimateLoading, setEstimateLoading] = useState(false);
  const [testSeconds, setTestSeconds] = useState(0);
  const [speedPreset, setSpeedPreset] = useState<"fast" | "balanced" | "quality">("balanced");
  const [hardSubtitles, setHardSubtitles] = useState(false);
  const [detected, setDetected] = useState<LanguageResult | null>(null);
  const [stagesExpanded, setStagesExpanded] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([
      api.meta().catch(() => null),
      api.listProjects().catch(() => null),
      api.health().catch(() => null),
      api.storage().catch(() => null),
    ])
      .then(([metaData, projectData, healthData, storageData]) => {
        if (!alive) return;
        if (metaData) setMeta(metaData);
        if (projectData) setProjects(projectData.projects);
        if (healthData) setHealth(healthData);
        if (storageData) setStorageInfo(storageData);
        if (!metaData || !projectData || !healthData) setOffline(true);
      })
      .finally(() => alive && setLoadingProjects(false));
    return () => {
      alive = false;
    };
  }, []);

  const modes = useMemo(
    () => MODES.filter((item) => item.id !== "demo" || health?.demo_enabled),
    [health?.demo_enabled]
  );

  const canCreate = useMemo(() => {
    if (mode === "upload") return Boolean(file) && rights && storageInfo?.can_start !== false && Boolean(health) && health?.can_start !== false;
    if (mode === "url") return Boolean(preview) && rights && storageInfo?.can_start !== false && Boolean(health) && health?.can_start !== false;
    return Boolean(health?.demo_enabled);
  }, [mode, file, rights, preview, storageInfo?.can_start, health?.can_start, health?.demo_enabled]);

  const createHint = useMemo(() => {
    if (offline || !health) return "កំពុងពិនិត្យការតភ្ជាប់ និងប្រព័ន្ធ…";
    if (mode === "upload" && !file) return "សូមជ្រើសវីដេអូជាមុន។";
    if (mode === "url" && !preview) return "សូមពិនិត្យតំណវីដេអូជាមុន។";
    if (mode !== "demo" && !rights) return "សូមធីកប្រអប់បញ្ជាក់សិទ្ធិប្រើវីដេអូ។";
    if (storageInfo?.can_start === false) return "ថាសបណ្ដោះអាសន្នមិនមានទំហំគ្រប់គ្រាន់ទេ។ ជ្រើសថាសផ្សេងក្នុង Settings។";
    if (health?.can_start === false) return "ប្រព័ន្ធមិនទាន់រួចរាល់ទេ។ សូមដោះស្រាយបញ្ហាដែលបង្ហាញខាងលើ។";
    if (!canCreate) return "សូមបំពេញព័ត៌មានដែលត្រូវការខាងលើ។";
    return "ពិនិត្យព័ត៌មានរួចហើយ — អាចចាប់ផ្តើមដំណើរការបាន។";
  }, [offline, mode, file, preview, rights, storageInfo?.can_start, health?.can_start, canCreate]);

  const loadEstimate = async (duration: number) => {
    if (!duration || duration <= 0) return;
    setEstimateLoading(true);
    try {
      setEstimate(await api.genericEstimate(duration));
    } catch {
      setEstimate(null);
    } finally {
      setEstimateLoading(false);
    }
  };

  useEffect(() => {
    if (preview?.duration) loadEstimate(Number(preview.duration));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview?.duration]);

  useEffect(() => {
    if (!file) return;
    api.storage(file.size / (1024 * 1024)).then(setStorageInfo).catch(() => undefined);
    const objectUrl = URL.createObjectURL(file);
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.onloadedmetadata = () => {
      if (Number.isFinite(probe.duration) && probe.duration > 0) loadEstimate(probe.duration);
      URL.revokeObjectURL(objectUrl);
    };
    probe.onerror = () => URL.revokeObjectURL(objectUrl);
    probe.src = objectUrl;
    return () => URL.revokeObjectURL(objectUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  const inspectUrl = async () => {
    if (!/^https?:\/\/.+/i.test(url.trim())) {
      setPreviewError("សូមបញ្ចូលតំណដែលត្រឹមត្រូវ (ចាប់ផ្តើមដោយ http)។");
      return;
    }
    setPreviewing(true);
    setPreviewError(null);
    setPreview(null);
    try {
      const result = await api.previewUrl(url.trim());
      setPreview(result.meta);
      api.storage(result.meta.size_mb, result.meta.duration).then(setStorageInfo).catch(() => undefined);
      const original = result.meta.original_title || result.meta.title || "";
      setOriginalTitle(original);
      if (!title.trim()) setTitle(cleanTitle(original));
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : "មិនអាចពិនិត្យតំណបានទេ");
    } finally {
      setPreviewing(false);
    }
  };

  const createProject = async () => {
    if (!canCreate || creating) return;
    if (mode === "upload" && file) {
      const problem = validateUploadFile(file);
      if (problem) {
        toast("error", problem, "ឯកសារមិនត្រឹមត្រូវ");
        return;
      }
    }
    setCreating(true);
    let createdProjectId: string | null = null;
    try {
      const form = new FormData();
      form.append("source_type", mode);
      form.append("language", language);
      form.append("style", style);
      form.append("hard_subtitles", hardSubtitles ? "true" : "false");
      if (title.trim()) form.append("title", cleanTitle(title) || title.trim());
      if (mode === "upload" && file) form.append("file", file);
      if (mode === "url") form.append("url", url.trim());
      form.append("rights_confirmed", rights ? "true" : "false");
      const payload = await api.createProject(form);
      createdProjectId = payload.project.id;
      const started = await api.startProject(payload.project.id, testSeconds || undefined, speedPreset);
      if (started.llm_pending) {
        const providerUnavailable = /network|unreachable/i.test(started.llm_blocker?.detail || "");
        toast(
          "info",
          providerUnavailable
            ? "AI provider មិនអាចភ្ជាប់បណ្តាញបានទេ។ គម្រោងនឹងផ្អាកមុនបកប្រែ។ ពិនិត្យអ៊ីនធឺណិត/firewall និងចុច តេស្តការភ្ជាប់ក្នុង Settings មុនបន្ត។"
            : "ប្រព័ន្ធនឹងផ្អាកមុនជំហានបកប្រែរហូតដល់អ្នកកំណត់ AI provider។ អ្នកអាចបន្តបានពេលក្រោយ។",
          providerUnavailable ? "ចាប់ផ្តើមបាន — AI មិនអាចភ្ជាប់បាន" : "ចាប់ផ្តើមបាន — ត្រូវការ AI provider",
          {
            action: { label: "ដាក់ API key", onClick: () => router.push("/settings?setup=1") },
            details: "Translate/Refine/Verify ត្រូវការ Gemini, Claude ឬ Ollama។",
          }
        );
      } else {
        toast(
          "success",
          testSeconds
            ? `កំពុងសាកល្បង ${testSeconds} វិនាទីដំបូង។`
            : "បានបង្កើតគម្រោង និងចាប់ផ្តើម pipeline!",
          "ជោគជ័យ"
        );
      }
      router.push(`/projects/${payload.project.id}/processing`);
    } catch (error) {
      const details = (error as { details?: unknown })?.details as
        | { checks?: { key?: string; fix_km?: string; fix_cmd?: string }[] }
        | undefined;
      const detailText = (details?.checks || [])
        .map((check) => `${check.key}: ${check.fix_km || ""} ${check.fix_cmd || ""}`)
        .join("\n");
      toast(
        "error",
        createdProjectId
          ? `បានបង្កើតគម្រោងហើយ ប៉ុន្តែចាប់ផ្តើមមិនបាន៖ ${error instanceof Error ? error.message : "មិនស្គាល់ហេតុផល"}`
          : error instanceof Error
            ? error.message
            : "មិនអាចបង្កើតគម្រោងបានទេ",
        "មានបញ្ហាក្នុងការចាប់ផ្តើម",
        {
          action: createdProjectId
            ? {
                label: "បើកគម្រោង ហើយព្យាយាមម្តងទៀត (Retry)",
                onClick: () => router.push(`/projects/${createdProjectId}/processing`),
              }
            : { label: "ព្យាយាមម្តងទៀត (Retry)", onClick: () => void createProject() },
          details: detailText || undefined,
        }
      );
      setCreating(false);
    }
  };

  const scrollToWorkspace = () => {
    document.getElementById("new-project")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="page-enter">
      {offline && (
        <div className="mb-5 flex items-center gap-2 rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-4 py-2.5 text-[12px] text-amber-200/90">
          <Radio size={14} className="animate-pulse" />
          <span className="font-khmer">
            Backend មិនទាន់ភ្ជាប់ — សូមបើក API នៅ port 8000 ដើម្បីប្រើ pipeline ពេញលេញ។
          </span>
        </div>
      )}

      {/* Studio hero */}
      <section className="studio-hero relative mb-8 grid overflow-hidden rounded-[26px] border lg:grid-cols-[1.15fr_0.85fr]">
        <div className="studio-hero-glow pointer-events-none absolute inset-0" />
        <div className="studio-hero-copy relative z-10 p-6 sm:p-8 xl:p-10">
          <div className="studio-kicker inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.14em]">
            <AudioLines size={13} />
            AI Khmer dubbing studio
          </div>
          <h1 className="mt-5 max-w-2xl font-khmer text-[34px] font-semibold leading-[1.28] text-white sm:text-[42px] xl:text-[48px]">
            ឱ្យរឿងរបស់អ្នក
            <br />
            <span className="studio-gradient-text">និយាយជាភាសាខ្មែរ</span>
          </h1>
          <p className="mt-4 max-w-xl font-khmer text-[13.5px] leading-[1.9] text-white/60">
            បកប្រែ កែសម្រួល និងបង្កើតសំឡេងខ្មែរ ក្នុងកន្លែងតែមួយ។ អ្នកអាចពិនិត្យ និងកែគ្រប់ប្រយោគ មុននាំចេញ។
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button onClick={scrollToWorkspace} className="btn btn-primary px-5">
              <Sparkles size={15} />
              <span className="font-khmer">ចាប់ផ្តើមគម្រោង</span>
              <ArrowRight size={15} />
            </button>
            <Link href="/projects" className="btn btn-ghost px-4">
              <Clapperboard size={15} />
              <span className="font-khmer">មើលគម្រោង</span>
            </Link>
          </div>
          <div className="studio-feature-row mt-7 grid grid-cols-2 gap-x-5 gap-y-3 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
            {FEATURES.map((feature) => {
              const Icon = feature.icon;
              return (
                <div key={feature.title} className="flex min-w-0 items-center gap-2.5">
                  <span className="studio-feature-icon grid h-8 w-8 shrink-0 place-items-center rounded-xl border">
                    <Icon size={14} />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate font-khmer text-[11.5px] font-medium text-white/80">{feature.title}</span>
                    <span className="block truncate font-khmer text-[10px] text-white/40">{feature.text}</span>
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="studio-audio-card relative z-10 m-4 flex min-h-[250px] flex-col justify-between overflow-hidden rounded-[21px] border p-5 sm:m-6 sm:p-6 lg:my-7 lg:mr-7">
          <div className="studio-audio-orbit pointer-events-none absolute -right-16 -top-20 h-64 w-64 rounded-full" />
          <div className="relative flex items-start justify-between gap-3">
            <div>
              <div className="text-[9px] font-semibold uppercase tracking-[0.18em] text-white/40">CamDub Studio · Studio preview</div>
              <div className="mt-2 font-khmer text-[14px] font-medium text-white/85">ពីវីដេអូ ទៅជាសំឡេងខ្មែរ</div>
            </div>
            <span className="studio-audio-chip inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[9px] font-semibold uppercase tracking-[0.08em]">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" /> Ready
            </span>
          </div>
          <div className="studio-waveform relative my-6 flex h-[92px] items-center justify-between gap-[3px]" aria-hidden="true">
            {HERO_WAVEFORM.map((height, index) => (
              <span key={index} style={{ height }} className={index > 24 ? "studio-wave-bar studio-wave-bar-khmer" : "studio-wave-bar"} />
            ))}
          </div>
          <div className="relative grid grid-cols-2 gap-2.5">
            <div className="studio-track rounded-xl border px-3 py-2.5">
              <div className="text-[9px] font-semibold uppercase tracking-[0.14em] text-white/35">Source</div>
              <div className="mt-1 flex items-center gap-2 font-khmer text-[11.5px] text-white/75"><span className="studio-track-dot bg-cyan-300" /> ភាសាចិន · Original</div>
            </div>
            <div className="studio-track rounded-xl border px-3 py-2.5">
              <div className="text-[9px] font-semibold uppercase tracking-[0.14em] text-white/35">Dub track</div>
              <div className="mt-1 flex items-center gap-2 font-khmer text-[11.5px] text-white/75"><span className="studio-track-dot bg-emerald-300" /> សំឡេងខ្មែរ · Voice</div>
            </div>
          </div>
        </div>
      </section>

      {/* Workspace */}
      <section id="new-project" className="scroll-mt-24">
        <div className="panel mb-5 grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
          {[
            ["01", "ជ្រើសវីដេអូ", "ផ្ទុកឯកសារ ឬបិទភ្ជាប់តំណ"],
            ["02", "ពិនិត្យព័ត៌មាន", "បញ្ជាក់ចំណងជើង និងភាសា"],
            ["03", "ដំណើរការ និងកែ", "តាមដានជំហាន រួចកែអត្ថបទខ្មែរ"],
            ["04", "នាំចេញ និងរក្សាទុក", "ជ្រើសទីតាំងរក្សាទុកវីដេអូរបស់អ្នក"],
          ].map(([number, titleText, description]) => (
            <div key={number} className="flex items-start gap-3 rounded-xl border border-white/[0.05] bg-black/15 p-3">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-emerald-400/20 bg-emerald-400/[0.07] text-[10px] font-semibold text-emerald-200/80">{number}</span>
              <div>
                <div className="font-khmer text-[12.5px] font-medium text-white/75">{titleText}</div>
                <div className="mt-0.5 font-khmer text-[11px] leading-relaxed text-white/35">{description}</div>
              </div>
            </div>
          ))}
        </div>
        <div className="grid gap-6 xl:grid-cols-[1.55fr_1fr]">
          <div className="panel relative overflow-hidden p-5 sm:p-7">
            <div className="pointer-events-none absolute -left-20 -top-24 h-56 w-56 rounded-full bg-emerald-400/[0.07] blur-3xl" />
            <div className="relative flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="eyebrow mb-1.5">គម្រោងថ្មី</div>
                <h2 className="font-khmer text-[19px] font-semibold text-white">បង្កើតគម្រោងថ្មី</h2>
                <p className="mt-1 font-khmer text-[12px] text-white/40">
                  ជ្រើសប្រភព ភាសា និងរចនាប័ទ្មរឿង រួចចាប់ផ្តើមបាន។
                </p>
              </div>
              <span className="chip chip-jade">
                <Sparkles size={11} />
                ស្វ័យប្រវត្តិ
              </span>
            </div>

            <div className="relative mt-5 grid grid-cols-3 gap-2 rounded-2xl border border-white/[0.06] bg-black/20 p-1.5">
              {modes.map((item) => {
                const Icon = item.icon;
                const active = mode === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => setMode(item.id)}
                    className={cn(
                      "group relative flex flex-col items-center gap-1 rounded-xl px-2 py-2.5 text-center transition-all duration-300 sm:flex-row sm:justify-center sm:gap-2",
                      active
                        ? "bg-gradient-to-br from-emerald-400/[0.16] to-cyan-400/[0.06] text-white shadow-[inset_0_0_0_1px_rgba(52,211,153,0.22)]"
                        : "text-white/40 hover:bg-white/[0.04] hover:text-white/70"
                    )}
                  >
                    <Icon size={15} className={active ? "text-emerald-300" : ""} />
                    <span className="font-khmer text-[13px]">{item.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="relative mt-4">
              {mode === "upload" && <>
                <UploadDropzone file={file} onFile={setFile} />
                {storageInfo?.needed_bytes != null && <div className={cn("mt-3 rounded-xl border px-3 py-2 font-khmer text-[12px]", storageInfo.can_start ? "border-white/10 bg-black/20 text-white/45" : "border-rose-400/25 bg-rose-400/[0.05] text-rose-200/85")}>
                  Temporary space: {(storageInfo.needed_bytes / 1024 ** 3).toFixed(2)} GB needed · {(storageInfo.free_bytes / 1024 ** 3).toFixed(1)} GB free.
                  {!storageInfo.can_start && <> Change the temporary folder in <Link href="/settings" className="underline">Settings</Link> before uploading.</>}
                </div>}
              </>}

              {mode === "url" && (
                <div className="min-h-[228px] rounded-3xl border border-white/[0.08] bg-black/20 p-5 sm:p-6">
                  <div className="mx-auto w-full max-w-xl">
                    <div className="flex items-center gap-3">
                      <div className="grid h-11 w-11 place-items-center rounded-2xl border border-white/10 bg-gradient-to-br from-cyan-400/20 to-emerald-400/5 text-cyan-300">
                        <Link2 size={19} />
                      </div>
                      <div>
                        <label className="block font-khmer text-[13px] text-white/65">
                          បិទភ្ជាប់តំណវីដេអូ
                        </label>
                        <p className="text-[12px] text-white/35">
                          YouTube, TikTok, Bilibili ឬតំណ MP4 ផ្ទាល់
                        </p>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                      <input
                        value={url}
                        onChange={(event) => {
                          setUrl(event.target.value);
                          setPreview(null);
                          setPreviewError(null);
                        }}
                        placeholder="https://www.youtube.com/watch?v=..."
                        className="input"
                        autoComplete="off"
                        spellCheck={false}
                      />
                      <button
                        onClick={inspectUrl}
                        disabled={previewing || !url.trim()}
                        className="btn btn-soft shrink-0"
                      >
                        {previewing ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
                        <span className="font-khmer">ពិនិត្យតំណ</span>
                      </button>
                    </div>

                    {previewError && (
                      <div role="alert" className="mt-3 rounded-xl border border-rose-400/25 bg-rose-400/[0.06] p-3.5">
                        <div className="flex items-start gap-2.5">
                          <AlertTriangle size={15} className="mt-0.5 shrink-0 text-rose-300" />
                          <div className="min-w-0 flex-1">
                            <div className="font-khmer text-[12.5px] leading-relaxed text-rose-100/85">{previewError}</div>
                            <div className="mt-3 flex flex-wrap gap-2">
                              <button type="button" onClick={inspectUrl} disabled={previewing} className="btn btn-ghost btn-sm font-khmer">{previewing ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />} សាកម្ដងទៀត</button>
                              <button type="button" onClick={() => { setMode("upload"); setPreviewError(null); }} className="btn btn-soft btn-sm font-khmer"><UploadCloud size={13} /> ផ្ទុកវីដេអូជំនួស</button>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    {preview && (
                      <div className="mt-3 flex gap-3 rounded-2xl border border-white/[0.07] bg-black/25 p-3">
                        {preview.thumbnail ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={preview.thumbnail}
                            alt=""
                            className="h-20 w-32 shrink-0 rounded-xl object-cover"
                          />
                        ) : (
                          <div className="grid h-20 w-32 shrink-0 place-items-center rounded-xl bg-white/[0.04] text-white/25">
                            <Link2 size={20} />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="line-clamp-2 font-khmer text-[13px] text-white/85">
                            {preview.title}
                          </div>
                          <div className="mt-1 flex flex-wrap gap-2 text-[12px] text-white/40">
                            {preview.duration ? <span>{fmtDuration(preview.duration)}</span> : null}
                            {preview.uploader ? <span>· {preview.uploader}</span> : null}
                            {preview.size_mb ? <span>· {preview.size_mb} MB</span> : null}
                          </div>
                          {preview.warnings.length > 0 && (
                            <div className="mt-1.5 font-khmer text-[12px] text-amber-200/80">
                              {preview.warnings.join(" ")}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="mt-3 rounded-2xl border border-cyan-400/15 bg-cyan-400/[0.04] p-3.5">
                      <div className="font-khmer text-[13px] text-white/75">ការរក្សាទុកឯកសារ</div>
                      <p className="mt-1 font-khmer text-[12px] leading-relaxed text-white/45">
                        ពិនិត្យ URL បង្ហាញតែព័ត៌មានវីដេអូ។ ឯកសារដំណើរការត្រូវបានរក្សាទុកបណ្តោះអាសន្ន ហើយអ្នកនឹងជ្រើសថតរក្សាទុក MP4 ពេលនាំចេញរួច។
                      </p>
                      {storageInfo && <p className="mt-2 break-all text-[11px] text-white/35">Temporary folder: {storageInfo.temp_dir} · {Math.max(0, storageInfo.free_bytes / 1024 ** 3).toFixed(1)} GB free</p>}
                      {storageInfo?.needed_bytes != null && <p className={cn("mt-1 font-khmer text-[12px]", storageInfo.can_start ? storageInfo.warning ? "text-amber-200/80" : "text-emerald-200/70" : "text-rose-200/85")}>{storageInfo.can_start ? "Estimated temporary space needed:" : "Not enough free space on this temporary drive. Change the temporary folder in Settings."} {(storageInfo.needed_bytes / 1024 ** 3).toFixed(2)} GB{storageInfo.warning ? " · space may be tight" : ""}</p>}
                      <Link href="/settings" className="mt-2 inline-flex text-[12px] text-cyan-200/75 hover:text-cyan-100">Change temporary folder in Settings →</Link>
                    </div>

                    <p className="mt-3 font-khmer text-[12px] leading-relaxed text-white/30">
                      យើងទាញយកតែវីដេអូដែលអ្នកមានសិទ្ធិប្រើ។ គ្មានការគាំទ្រ live, playlist ឬ DRM ឡើយ។
                    </p>
                  </div>
                </div>
              )}

              {mode === "demo" && (
                <div className="flex min-h-[228px] flex-col justify-center rounded-3xl border border-emerald-400/15 bg-gradient-to-br from-emerald-400/[0.05] to-cyan-400/[0.02] p-6">
                  <div className="flex items-center gap-3">
                    <div className="grid h-12 w-12 place-items-center rounded-2xl border border-emerald-400/25 bg-emerald-400/10 text-emerald-300">
                      <FlaskConical size={20} />
                    </div>
                    <div>
                      <div className="font-khmer text-[14px] font-medium text-white/90">
                        ឈុតសាកល្បង — ជួបគ្នាឡើងវិញ
                      </div>
                      <div className="mt-0.5 text-[10.5px] text-white/35">
                        14 ប្រយោគ · 2 តួអង្គ · សំឡេងខ្មែរ
                      </div>
                    </div>
                  </div>
                  <div className="mt-4 space-y-2">
                    {[
                      ["你好，好久不见。", "សួស្តី យូរហើយមិនបានជួបគ្នា។"],
                      ["你今天过得怎么样？", "ថ្ងៃនេះឯងសុខសប្បាយយ៉ាងណា?"],
                    ].map(([zh, km]) => (
                      <div
                        key={zh}
                        className="rounded-xl border border-white/[0.06] bg-black/25 px-3.5 py-2.5"
                      >
                        <div className="text-[10.5px] text-white/35">{zh}</div>
                        <div className="mt-1 font-khmer text-[12.5px] text-white/75">{km}</div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-4 flex items-center gap-2 text-[10.5px] text-emerald-300/70">
                    <CheckCircle2 size={12} />
                    សាកល្បងបានភ្លាមៗ ដោយមិនចាំបាច់ផ្ទុកវីដេអូ
                  </div>
                </div>
              )}
            </div>

            {(estimateLoading || estimate) && (
              <div className="relative mt-4 rounded-2xl border border-white/[0.07] bg-black/20 p-4">
                {estimateLoading && !estimate ? (
                  <div className="flex items-center gap-2 font-khmer text-[12px] text-white/45">
                    <Loader2 size={14} className="animate-spin text-emerald-300" />
                    កំពុងប៉ាន់ស្មានពេលវេលា…
                  </div>
                ) : estimate ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-khmer text-[12.5px] text-white/70">
                        <Gauge size={14} className="text-emerald-300" />
                        ការប៉ាន់ស្មាន
                        <span className="text-[10.5px] text-white/30">(មិនមែនពេលវេលាពិត)</span>
                      </div>
                      <span className="chip chip-aqua text-[10px]">
                        <Clock size={10} />
                        {fmtEstimate(estimate.total_seconds)}
                      </span>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                      <div className="rounded-lg bg-white/[0.03] px-2.5 py-2">
                        <div className="text-white/30">STT</div>
                        <div className="mt-0.5 font-khmer text-white/70">
                          {estimate.stt.model}
                          {estimate.stt.download_mb > 0
                            ? ` · ${estimate.stt.download_mb} MB`
                            : ""}
                        </div>
                      </div>
                      <div className="rounded-lg bg-white/[0.03] px-2.5 py-2">
                        <div className="text-white/30">សំឡេងនិយាយ</div>
                        <div className="mt-0.5 font-khmer text-white/70">
                          {fmtDuration(estimate.speech_seconds)}
                        </div>
                      </div>
                      <div className="rounded-lg bg-white/[0.03] px-2.5 py-2">
                        <div className="font-khmer text-white/35">ថាស</div>
                        <div className="mt-0.5 font-khmer text-white/70">
                          ~{estimate.disk_need_gb} GB
                        </div>
                      </div>
                      <div className="rounded-lg bg-white/[0.03] px-2.5 py-2">
                        <div className="text-white/30">ហាដវែរ</div>
                        <div className="mt-0.5 font-khmer text-white/70">
                          {estimate.hardware.gpu.cuda
                            ? estimate.hardware.gpu.name || "GPU"
                            : `CPU ${estimate.hardware.cpu_cores} core`}
                        </div>
                      </div>
                    </div>
                    <div className="mt-3">
                      <div className="mb-2 font-khmer text-[12.5px] text-white/40">ល្បឿនដំណើរការ</div>
                      <div className="flex flex-wrap gap-2">
                        {([
                          ["fast", "លឿន", "FFmpeg លឿនជាងគេ; សំឡេងនិយាយដើមអាចនៅឮក្នុងផ្ទៃខាងក្រោយ។"],
                          ["balanced", "ធម្មតា", "Demucs គុណភាពដើម; ប្រើ GPU ប្រសិនបើមាន។"],
                          ["quality", "គុណភាពខ្ពស់", "Demucs បន្ថែមការវិភាគ; ចំណាយពេលយូរជាង។"],
                        ] as const).map(([value, label]) => (
                          <button key={value} type="button" onClick={() => setSpeedPreset(value)} className={cn(
                            "rounded-full border px-3 py-1.5 font-khmer text-[12px] transition",
                            speedPreset === value ? "border-emerald-400/40 bg-emerald-400/15 text-emerald-200" : "border-white/10 text-white/45 hover:border-white/20"
                          )}>{label}</button>
                        ))}
                      </div>
                      <p className="mt-2 font-khmer text-[12px] leading-relaxed text-amber-100/60">
                        {speedPreset === "fast" ? "Fast ប្រើ FFmpeg ដោយមិនញែកសំឡេងនិយាយចេញទេ ដូច្នេះសំឡេងដើមអាចនៅឮ។" : speedPreset === "quality" ? "Quality រក្សា Demucs និងបន្ថែមការវិភាគសម្រាប់លទ្ធផលស្អាតជាង តែយឺតជាង។" : "Balanced ប្រើ Demucs ជាមួយការកំណត់គុណភាពដើម។"}
                      </p>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <span className="font-khmer text-[12.5px] text-white/40">សាកល្បងមុន៖</span>
                      {[0, ...TEST_OPTIONS].map((seconds) => (
                        <button
                          key={seconds}
                          type="button"
                          onClick={() => setTestSeconds(seconds)}
                          className={cn(
                            "rounded-full border px-2.5 py-1 font-khmer text-[12.5px] transition",
                            testSeconds === seconds
                              ? "border-emerald-400/40 bg-emerald-400/15 text-emerald-200"
                              : "border-white/10 text-white/45 hover:border-white/20 hover:text-white/70"
                          )}
                        >
                          {seconds === 0 ? "ពេញ" : `${seconds} វិនាទី`}
                        </button>
                      ))}
                    </div>
                    <p className="mt-2 font-khmer text-[12.5px] leading-relaxed text-white/30">
                      ការសាកល្បងខ្លីអាចខុសពីវីដេអូពេញ។ ប្រើវាដើម្បីផ្ទៀងផ្ទាត់សំឡេង និងការបកប្រែមុននឹងដំណើរការទាំងអស់។
                    </p>
                  </>
                ) : null}
              </div>
            )}

            <div className="relative mt-5 grid gap-4 sm:grid-cols-2">
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="font-khmer text-[13px] text-white/55">
                    ឈ្មោះគម្រោង <span className="text-white/25">(ជម្រើស)</span>
                  </label>
                  <span
                    className={cn(
                      "text-[12px] tabular-nums",
                      title.length > 72 ? "text-amber-300/80" : "text-white/25"
                    )}
                  >
                    {title.length}/80
                  </span>
                </div>
                <input
                  value={title}
                  maxLength={80}
                  onChange={(event) => setTitle(event.target.value)}
                  onBlur={() => setTitle((value) => cleanTitle(value) || value)}
                  placeholder="ឧ. ភាគ 04 — ជួបគ្នាឡើងវិញ"
                  className="input"
                />
                {originalTitle && originalTitle !== title && (
                  <div className="mt-1.5 flex items-start gap-1.5 font-khmer text-[13px] leading-relaxed text-white/35">
                    <Info size={11} className="mt-1 shrink-0" />
                    <span className="line-clamp-2 flex-1">ចំណងជើងដើម៖ {originalTitle}</span>
                    <button
                      type="button"
                      onClick={() => setTitle(cleanTitle(originalTitle))}
                      className="shrink-0 text-emerald-300/75 transition hover:text-emerald-200"
                    >
                      សម្អាត
                    </button>
                  </div>
                )}
              </div>
              <div>
                <label className="mb-1.5 block font-khmer text-[13px] text-white/55">
                  ភាសាប្រភព
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {meta.languages.map((lang) => (
                    <button
                      key={lang.id}
                      onClick={() => setLanguage(lang.id)}
                      title={lang.label_en || lang.id.toUpperCase()}
                      className={cn(
                        "rounded-xl border px-2 py-2 text-left text-[11.5px] font-medium transition-all",
                        language === lang.id
                          ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                          : "border-white/[0.07] bg-white/[0.02] text-white/45 hover:border-white/15 hover:text-white/75"
                      )}
                    >
                      <span className="font-khmer">{lang.label}</span>
                      {lang.label_en && (
                        <span className="ml-1 font-khmer text-[12.5px] text-white/30">
                          ({lang.label_en})
                        </span>
                      )}
                    </button>
                  ))}
                </div>
                {detected && (
                  <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-cyan-400/20 bg-cyan-400/[0.06] px-2.5 py-2 font-khmer text-[12.5px] leading-relaxed text-cyan-100/80">
                    <Languages size={12} className="mt-0.5 shrink-0" />
                    <span>
                      រកឃើញ៖ {meta.languages.find((l) => l.id === detected.lang)?.label || detected.lang}
                      {detected.mixed ? " (ភាសាលាយ)" : ""} · {Math.round(detected.confidence * 100)}%
                    </span>
                  </div>
                )}
              </div>
            </div>

            <div className="relative mt-4">
              <label className="mb-1.5 block font-khmer text-[13px] text-white/50">
                រចនាប័ទ្មរឿង <span className="text-white/25">(ប្រើក្នុង Refine)</span>
              </label>
              <div className="flex flex-wrap gap-1.5">
                {meta.styles.map((item) => (
                  <button
                    key={item.id}
                    onClick={() => setStyle(item.id)}
                    className={cn(
                      "rounded-full border px-3 py-1.5 text-[11px] transition-all",
                      style === item.id
                        ? "border-cyan-400/35 bg-cyan-400/10 text-cyan-200"
                        : "border-white/[0.07] bg-white/[0.02] text-white/40 hover:border-white/15 hover:text-white/70"
                    )}
                  >
                    <span className="font-khmer">{item.label}</span>
                    {item.label_en && (
                      <span className="ml-1.5 hidden text-[9px] text-white/25 sm:inline">
                        {item.label_en}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>

            <label className="relative mt-3 flex cursor-pointer items-start gap-2.5 rounded-xl border border-white/[0.07] bg-black/20 px-3.5 py-3">
              <input
                type="checkbox"
                checked={hardSubtitles}
                onChange={(event) => setHardSubtitles(event.target.checked)}
                className="mt-0.5 h-4 w-4 accent-cyan-400"
              />
              <span className="min-w-0">
                <span className="font-khmer text-[12.5px] text-white/70">
                  វីដេអូមានអក្សររត់ដើមដុតក្នុងរូប
                </span>
                <span className="mt-0.5 block font-khmer text-[12.5px] leading-relaxed text-white/35">
                  យើងនឹងរកតំបន់អក្សរ ហើយគ្រប/ព្រិលវានៅពេលនាំចេញ MP4។
                </span>
              </span>
            </label>

            {mode !== "demo" && (
              <label className="relative mt-4 flex cursor-pointer items-start gap-2.5 rounded-xl border border-white/[0.07] bg-black/20 px-3.5 py-3">
                <input
                  type="checkbox"
                  checked={rights}
                  onChange={(event) => setRights(event.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-emerald-400"
                />
                <span className="font-khmer text-[13px] leading-relaxed text-white/55">
                  ខ្ញុំមានសិទ្ធិប្រើវីដេអូនេះ ហើយទទួលខុសត្រូវលើការប្រើប្រាស់របស់ខ្ញុំ។
                </span>
              </label>
            )}

            {health && !health.llm_live && (
              <div className="relative mt-4 rounded-2xl border border-amber-400/25 bg-amber-400/[0.06] p-3.5">
                <div className="flex items-start gap-2.5">
                  <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-amber-400/30 bg-amber-400/10 text-amber-300">
                    <AlertTriangle size={15} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="font-khmer text-[13px] font-semibold text-amber-100">
                      ត្រូវការ AI key សម្រាប់ការបកប្រែ
                    </div>
                    <p className="mt-1 font-khmer text-[12px] leading-relaxed text-amber-100/65">
                      អ្នកអាចចាប់ផ្តើមបាន។ ប្រព័ន្ធនឹងផ្អាកនៅជំហានបកប្រែ ហើយបន្តវិញពេលអ្នកដាក់ key។
                    </p>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <Link href="/settings?setup=1" className="btn btn-soft btn-sm">
                        <Settings size={13} />
                        <span className="font-khmer">កំណត់ AI key</span>
                      </Link>
                      <details className="group relative">
                        <summary className="btn btn-ghost btn-sm cursor-pointer list-none">
                          <Info size={13} />
                          <span className="font-khmer">របៀបដំឡើង</span>
                        </summary>
                        <div className="absolute left-0 top-full z-20 mt-2 w-[min(88vw,420px)] rounded-xl border border-white/10 bg-[#0b1015] p-3 shadow-2xl">
                          <div className="font-khmer text-[12px] leading-relaxed text-white/65">
                            <p className="font-semibold text-white/80">Ollama (ឥតគិតថ្លៃ)</p>
                            <code className="mt-1 block rounded bg-black/40 px-2 py-1 text-[11px] text-emerald-200">
                              ollama pull qwen2.5:7b
                            </code>
                            <code className="mt-1 block rounded bg-black/40 px-2 py-1 text-[11px] text-emerald-200">
                              ollama serve
                            </code>
                            <p className="mt-2.5 font-semibold text-white/80">Gemini</p>
                            <p>បង្កើត key នៅ Google AI Studio រួចបិទភ្ជាប់ក្នុងការកំណត់។</p>
                          </div>
                        </div>
                      </details>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {health?.start_blockers && health.start_blockers.length > 0 && (
              <div className="relative mt-3 rounded-xl border border-rose-400/25 bg-rose-400/[0.06] px-3.5 py-3">
                <div className="flex items-center gap-2 font-khmer text-[12.5px] text-rose-200">
                  <AlertTriangle size={14} />
                  ត្រូវដោះស្រាយមុននឹងចាប់ផ្តើម
                </div>
                <ul className="mt-1.5 space-y-1 font-khmer text-[13px] text-rose-100/70">
                  {health.start_blockers.map((check) => (
                    <li key={check.key}>
                      {check.label || check.key}: {check.fix_km || check.detail || ""}
                      {check.fix_cmd && (
                        <code className="ml-1 rounded bg-black/40 px-1.5 py-0.5 text-[10.5px] text-rose-100/80">
                          {check.fix_cmd}
                        </code>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="relative mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-5">
              <div className="flex items-center gap-2 text-[12px] text-white/35">
                <ShieldCheck size={14} className="text-emerald-400/60" />
                <span className="font-khmer">ឯកសាររបស់អ្នកត្រូវបានរក្សាទុកក្នុងម៉ាស៊ីនរបស់អ្នក</span>
              </div>
              <div className="flex flex-col items-end gap-1.5">
                <button
                  onClick={createProject}
                  disabled={!canCreate || creating}
                  className="btn btn-primary min-w-[172px]"
                >
                  {creating ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      <span className="font-khmer">កំពុងបង្កើត…</span>
                    </>
                  ) : (
                    <>
                      <Wand2 size={16} />
                      <span className="font-khmer">
                        {testSeconds
                          ? `សាកល្បង ${testSeconds} វិនាទីដំបូង`
                          : "ចាប់ផ្តើមដំណើរការ"}
                      </span>
                    </>
                  )}
                </button>
                <span className={cn("font-khmer text-[11px] text-right", canCreate ? "text-emerald-200/45" : "text-white/35")}>
                  {createHint}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-5">
            <div className="panel p-5">
              <div className="flex items-center justify-between">
                <div>
                  <div className="eyebrow mb-1">ដំណើរការ</div>
                  <h3 className="font-khmer text-[15px] font-medium text-white/90">ដំណើរការ 10 ជំហាន</h3>
                </div>
                <span className="chip chip-aqua text-[11px]">
                  <Zap size={10} />
                  ស្វ័យប្រវត្តិ
                </span>
              </div>
              <div className="relative mt-4">
                <div className="absolute bottom-3 left-[11px] top-3 w-px bg-gradient-to-b from-emerald-400/40 via-white/10 to-transparent" />
                <div className="space-y-2.5">
                  {(stagesExpanded ? meta.stages : meta.stages.slice(0, 7)).map(
                    (stage, index) => (
                      <div key={stage.key} className="relative flex items-center gap-3">
                        <span className="relative z-10 grid h-[23px] w-[23px] shrink-0 place-items-center rounded-full border border-white/10 bg-[#0b0f14] text-[9px] font-semibold text-white/35">
                          {index + 1}
                        </span>
                        <span className="font-khmer text-[13px] text-white/45">
                          {stage.label}
                        </span>
                        <span className="ml-auto text-[12px] text-white/30">
                          {stage.label_en}
                        </span>
                      </div>
                    )
                  )}
                  {meta.stages.length > 7 && (
                    <button
                      type="button"
                      onClick={() => setStagesExpanded((value) => !value)}
                      className="ml-[35px] inline-flex items-center gap-1 font-khmer text-[12.5px] text-white/35 transition hover:text-white/70"
                    >
                      {stagesExpanded ? (
                        <>
                          <ChevronUp size={12} /> បង្ហាញតិច
                        </>
                      ) : (
                        <>
                          <ChevronDown size={12} /> + {meta.stages.length - 7} ជំហានបន្ថែម
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="panel relative overflow-hidden p-5">
              <div className="pointer-events-none absolute -right-10 -top-12 h-36 w-36 rounded-full bg-gold-400/[0.08] blur-2xl" />
              <div className="flex items-center gap-2">
                <Sparkles size={14} className="text-gold-400" />
                <span className="eyebrow text-[11px]">កែសម្រួលខ្មែរ</span>
              </div>
              <h3 className="mt-2 font-khmer text-[15px] font-medium text-white/90">
                សំឡេងខ្មែរធម្មជាតិ
              </h3>
              <p className="mt-1.5 font-khmer text-[13px] leading-relaxed text-white/40">
                AI កែវាក្យសម្ព័ន្ធឱ្យស្តាប់ដូចជនជាតិខ្មែរ តាមរចនាប័ទ្មរឿង
                និងវចនានុក្រមឈ្មោះរបស់អ្នក។
              </p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {["ធម្មជាតិ", "ខ្លីខ្លឹម", "អារម្មណ៍", "ផ្លូវការ"].map((tag) => (
                  <span key={tag} className="chip text-[9.5px] font-khmer text-white/45">
                    {tag}
                  </span>
                ))}
              </div>
              <Link
                href="/settings"
                className="mt-4 inline-flex items-center gap-1 text-[10.5px] text-emerald-300/80 transition hover:text-emerald-200"
              >
                កំណត់ AI provider
                <ArrowRight size={12} />
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Recent projects */}
      <section className="mt-12">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="eyebrow mb-1.5">គម្រោងថ្មីៗ</div>
            <h2 className="font-khmer text-[20px] font-semibold text-white">គម្រោងថ្មីៗ</h2>
          </div>
          <Link href="/projects" className="btn btn-ghost btn-sm">
            <span className="font-khmer">មើលទាំងអស់</span>
            <ArrowRight size={13} />
          </Link>
        </div>

        {loadingProjects ? (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="panel overflow-hidden p-3">
                <div className="skeleton h-[112px] w-full rounded-2xl" />
                <div className="skeleton mt-4 h-3.5 w-2/3" />
                <div className="skeleton mt-2 h-2.5 w-1/2" />
              </div>
            ))}
          </div>
        ) : projects.length === 0 ? (
          <EmptyState
            icon={Clapperboard}
            title="មិនទាន់មានគម្រោង"
            description="បង្កើតគម្រោងដំបូងរបស់អ្នក ដើម្បីចាប់ផ្តើមបកប្រែ និងបង្កើតសំឡេងខ្មែរ។"
            action={
              <button onClick={scrollToWorkspace} className="btn btn-primary btn-sm">
                <Play size={13} />
                <span className="font-khmer">ចាប់ផ្តើមគម្រោងដំបូង</span>
              </button>
            }
          />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {projects.slice(0, 8).map((project) => (
              <ProjectCard key={project.id} project={project} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

