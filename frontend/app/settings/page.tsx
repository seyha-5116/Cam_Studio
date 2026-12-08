"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowUp,
  BadgeCheck,
  Bot,
  Check,
  Cpu,
  Eye,
  EyeOff,
  FlaskConical,
  FolderOpen,
  Languages,
  Layers,
  Loader2,
  Mic2,
  RefreshCw,
  Save,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Volume2,
  Zap,
} from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { StorageFolderPicker } from "@/components/StorageFolderPicker";
import { useToast } from "@/components/ToastProvider";
import { api } from "@/lib/api";
import { FALLBACK_META } from "@/lib/meta";
import type { ConnectionTest, Health, Meta, ProviderInfo, ProviderStatus, ProviderTestResult, Settings, StorageInfo } from "@/lib/types";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

const PROVIDERS = [
  {
    id: "demo",
    name: "Demo engine",
    desc: "សម្រាប់សាកល្បងតែប៉ុណ្ណោះ — មិនអាចបកប្រែពិតបានទេ",
    icon: FlaskConical,
    tone: "text-emerald-300",
    badge: "មិនផ្ទាល់",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    desc: "Free tier · គុណភាពបកប្រែល្អ",
    icon: Sparkles,
    tone: "text-cyan-300",
    badge: "Free tier",
  },
  {
    id: "claude",
    name: "Anthropic Claude",
    desc: "គិតតាម token · Refine កម្រិតខ្ពស់",
    icon: Bot,
    tone: "text-gold-400",
    badge: "Paid",
  },
  {
    id: "ollama",
    name: "Ollama (Local)",
    desc: "Offline · ត្រូវការ GPU/CPU និង ollama serve",
    icon: Cpu,
    tone: "text-violet-300",
    badge: "Local",
  },
  {
    id: "nllb",
    name: "NLLB-200 (Local)",
    desc: "បកប្រែចិន→ខ្មែរ · មិនបាច់ key · offline បន្ទាប់ពីទាញយក model",
    icon: Languages,
    tone: "text-teal-300",
    badge: "Local",
  },
];

const MODEL_HINT: Record<string, string> = {
  demo: "local-demo",
  // F20: gemini-3.7-flash is the model verified working with John's key
  // (gemini-3.5-flash-lite does not exist for this key).
  gemini: "gemini-3.7-flash",
  claude: "claude-haiku-5-5",
  ollama: "qwen2.5:7b",
  nllb: "facebook/nllb-200-distilled-600M",
};

const OLLAMA_MODELS = ["qwen2.5:7b", "qwen2.5:14b", "llama3.1:8b", "mistral:7b"];

const NLLB_MODELS = [
  "facebook/nllb-200-distilled-600M",
  "facebook/nllb-200-distilled-1.3B",
  "facebook/nllb-200-1.3B",
  "facebook/nllb-200-3.3B",
];

const DEFAULTS: Settings = {
  llm_provider: "demo",
  // F20: default model verified working with John's key.
  llm_model: "gemini-3.7-flash",
  nllb_model: "facebook/nllb-200-distilled-600M",
  gemini_api_key: "",
  gemini_quota_project: "",
  claude_api_key: "",
  ollama_url: "http://127.0.0.1:11434",
  tts_provider: "edge",
  tts_voice_male: "km-KH-PisethNeural",
  tts_voice_female: "km-KH-SreymomNeural",
  auto_refine: true,
  stt_model: "small",
  stt_device: "auto",
  stt_compute: "auto",
  demucs_device: "auto",
  require_coverage: true,
  llm_rpm: 12,
  llm_burst: 3,
  llm_retries: 4,
  llm_cache: true,
  temp_dir: "",
  delete_after_download: true,
  retention_hours: 24,
  max_source_mb: 4096,
};

export default function SettingsPage() {
  const { toast } = useToast();
  const [form, setForm] = useState<Settings>(DEFAULTS);
  const [savedForm, setSavedForm] = useState<Settings | null>(null);
  const [meta, setMeta] = useState<Meta>(FALLBACK_META);
  const [status, setStatus] = useState<{ ffmpeg: boolean; edge_tts: boolean; llm_live: boolean } | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [health, setHealth] = useState<Health | null>(null);
  const [showKeys, setShowKeys] = useState<Record<string, boolean>>({});
  // P9: per-provider status, priority order and per-provider test results.
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [providerPriority, setProviderPriority] = useState<string[]>(PROVIDERS.map((item) => item.id));
  const [providerTests, setProviderTests] = useState<Record<string, ProviderTestResult | null>>({});
  const [testingProvider, setTestingProvider] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<ConnectionTest | null>(null);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);

  const load = async () => {
    try {
      const [settingsData, metaData, healthData, providersData] = await Promise.all([
        api.settings(),
        api.meta().catch(() => FALLBACK_META),
        api.health().catch(() => null),
        api.getProviders().catch(() => null),
      ]);
      if (providersData) {
        setProviders(providersData.providers);
        if (providersData.priority?.length) setProviderPriority(providersData.priority);
      }
      const loadedForm = { ...DEFAULTS, ...settingsData.settings };
      setForm(loadedForm);
      setSavedForm(loadedForm);
      setStorage(settingsData.storage);
      setStatus(settingsData.status);
      setHealth(healthData);
      setMeta(metaData);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចទាញការកំណត់បានទេ");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // P9: the processing page links here as /settings?setup=1#ai-provider.
  // Scroll to the AI Provider section once the page has loaded.
  useEffect(() => {
    if (loading) return;
    try {
      if (
        window.location.hash === "#ai-provider" ||
        new URLSearchParams(window.location.search).get("setup") === "1"
      ) {
        document.getElementById("ai-provider")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    } catch {
      /* no hash/scroll support — stay at the top */
    }
  }, [loading]);

  const update = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const hasUnsavedChanges = savedForm !== null && JSON.stringify(form) !== JSON.stringify(savedForm);

  const chooseProvider = (provider: string) => {
    setForm((current) => ({
      ...current,
      llm_provider: provider,
      llm_model:
        current.llm_model === MODEL_HINT[current.llm_provider] ||
        !current.llm_model ||
        Object.values(MODEL_HINT).includes(current.llm_model)
          ? MODEL_HINT[provider]
          : current.llm_model,
    }));
  };

  // P9: test ONE provider immediately and show the result + model_used.
  const testProviderNow = async (provider: string, afterSave = false) => {
    if (provider === "demo") return;
    setTestingProvider(provider);
    try {
      const result = await api.testProvider(provider);
      setProviderTests((current) => ({ ...current, [provider]: result }));
      setProviders((current) =>
        current.map((info) =>
          info.id === provider
            ? { ...info, status: result.ok ? "connected" : "error", model_used: result.model_used }
            : info
        )
      );
      if (result.ok) {
        setStatus((current) => (current ? { ...current, llm_live: true } : current));
        toast(
          "success",
          `${result.model_used || provider} · ${result.latency_ms ?? "?"}ms — ${result.message_km}`,
          afterSave ? t("settings", "revalidated") : t("settings", "testOk")
        );
        if (afterSave) {
          const resumedCount = Number(result.resumed_count || 0);
          if (resumedCount > 0) {
            toast(
              "success",
              `${resumedCount} paused project(s) resumed from saved progress.`,
              "Processing continued"
            );
          }
        }
      } else {
        toast("error", result.message_km, t("settings", "testFailed"));
      }
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចតេស្តបានទេ");
    } finally {
      setTestingProvider(null);
    }
  };

  // P9: move a provider up/down in the priority order and persist it.
  const moveProvider = (providerId: string, delta: -1 | 1) => {
    const next = [...providerPriority];
    const idx = next.indexOf(providerId);
    const swap = idx + delta;
    if (idx < 0 || swap < 0 || swap >= next.length) return;
    [next[idx], next[swap]] = [next[swap], next[idx]];
    setProviderPriority(next);
    void api
      .saveProviders({ priority: next })
      .catch(() => toast("error", "មិនអាចរក្សាទុកលំដាប់អាទិភាពបានទេ"));
  };

  const save = async () => {
    if (!savedForm) return;
    const changes: Partial<Settings> = {};
    (Object.keys(form) as (keyof Settings)[]).forEach((key) => {
      if (form[key] !== savedForm[key]) {
        Object.assign(changes, { [key]: form[key] });
      }
    });
    if (Object.keys(changes).length === 0) return;

    setSaving(true);
    try {
      // Send only edited fields. In particular, a stale/unavailable storage
      // folder must not prevent unrelated AI, voice, or Whisper settings from
      // being saved.
      const result = await api.updateSettings(changes);
      const saved = { ...DEFAULTS, ...result.settings };
      setForm(saved);
      setSavedForm(saved);
      toast("success", "បានរក្សាទុកការកំណត់", "ជោគជ័យ");
      // P9: after saving a new key / model / provider, re-validate right
      // away so "key changed but still not connected" cannot persist
      // silently — the fresh test result replaces the old status.
      const keyOrModelChanged = ["gemini_api_key", "gemini_quota_project", "claude_api_key", "llm_model", "llm_provider", "nllb_model", "ollama_url"].some(
        (key) => key in changes
      );
      if (keyOrModelChanged) void testProviderNow(saved.llm_provider, true);
      void api.storage().then(setStorage).catch(() => undefined);
      void api.health().then((healthData) => setStatus({
        ffmpeg: Boolean(healthData.ffmpeg),
        edge_tts: Boolean(healthData.edge_tts),
        llm_live: Boolean(healthData.llm_live),
      })).catch(() => undefined);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចរក្សាទុកបានទេ");
    } finally {
      setSaving(false);
    }
  };

  const cleanTemporaryFiles = async () => {
    setCleaning(true);
    try {
      const result = await api.cleanupStorage();
      const freshStorage = await api.storage();
      setStorage(freshStorage);
      toast("success", `Cleaned ${result.cleaned} temporary workspace(s).`);
    } catch (error) {
      toast("error", error instanceof Error ? error.message : "Cleanup failed");
    } finally { setCleaning(false); }
  };

  const chooseTemporaryFolder = async (path: string) => {
    setBrowseOpen(false);
    setForm((current) => ({ ...current, temp_dir: path }));
    setSaving(true);
    try {
      const result = await api.updateSettings({ temp_dir: path });
      const savedPath = result.settings.temp_dir || path;
      setForm((current) => ({ ...current, temp_dir: savedPath }));
      setSavedForm((current) => ({ ...(current || DEFAULTS), temp_dir: savedPath }));
      toast("success", "បានកំណត់ថតបណ្ដោះអាសន្នថ្មីរួចហើយ។", "បានរក្សាទុក");
      void api.storage().then(setStorage).catch(() => undefined);
    } catch (error) {
      toast("error", error instanceof Error ? error.message : "មិនអាចរក្សាទុកថតនេះបានទេ។");
    } finally { setSaving(false); }
  };

  const testConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await api.testSettings(form);
      setTestResult(result);
      if (result.ok) {
        setStatus((current) => (current ? { ...current, llm_live: true } : current));
        toast(
          "success",
          `${result.provider} · ${result.model} · ${result.latency_ms}ms`,
          "ការភ្ជាប់ជោគជ័យ"
        );
      } else {
        toast("error", result.message_km, "ការភ្ជាប់បរាជ័យ", {
          details: `${result.provider}/${result.model} · ${result.error_kind || "unknown"}`,
        });
      }
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចតេស្តបានទេ", "ការភ្ជាប់បរាជ័យ", {
        // F22: "/api/health" does not exist as a Next route — the backend
        // health endpoint is reached through the backend proxy.
        action: { label: "ពិនិត្យ backend", onClick: () => window.open("/backend-proxy/api/health", "_blank") },
      });
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div className="page-enter">
        <div className="skeleton mb-6 h-10 w-64 rounded-xl" />
        <div className="grid gap-5 xl:grid-cols-[1.35fr_1fr]">
          <div className="skeleton h-[520px] w-full rounded-3xl" />
          <div className="skeleton h-[360px] w-full rounded-3xl" />
        </div>
      </div>
    );
  }

  const activeProvider = PROVIDERS.find((provider) => provider.id === form.llm_provider);
  const providerKeySet = form.llm_provider === "gemini"
    ? Boolean(form.gemini_api_key_set || form.gemini_api_key)
    : form.llm_provider === "claude"
      ? Boolean(form.claude_api_key_set || form.claude_api_key)
      : true;
  const llmNetworkLive = testResult ? testResult.ok : Boolean(health?.llm_live ?? status?.llm_live);
  const llmStatusLabel = form.llm_provider === "demo"
    ? "របៀបសាកល្បង (Demo)"
    : form.llm_provider === "ollama"
      ? llmNetworkLive ? "ភ្ជាប់ Ollama" : "មិនទាន់ភ្ជាប់ Ollama"
      : llmNetworkLive
        ? "បណ្តាញភ្ជាប់ — តេស្ត key"
        : providerKeySet ? "បណ្តាញមិនអាចភ្ជាប់" : "ត្រូវការ key";
  const llmStatusHint = llmNetworkLive
    ? form.llm_provider === "ollama" ? "Ollama អាចទាក់ទងបាន" : "សូមចុច តេស្តការភ្ជាប់ ដើម្បីផ្ទៀងផ្ទាត់ API key"
    : form.llm_provider === "ollama"
      ? "ពិនិត្យ Ollama URL និងបើក ollama serve"
      : providerKeySet ? "ពិនិត្យអ៊ីនធឺណិត និង firewall; key នៅតែបានរក្សាទុក" : "បញ្ចូល API key ក្នុង Settings";

  // P9: per-provider status — live provider list first, local fallback
  // second (demo always works offline; the active provider follows the
  // existing llm_live / key-set logic when the endpoint is unavailable).
  const providerStatusFor = (providerId: string): ProviderStatus => {
    const info = providers.find((item) => item.id === providerId);
    if (info) return info.status;
    if (providerId === "demo") return "connected";
    if (providerId !== form.llm_provider) return "not_connected";
    if (llmNetworkLive) return "connected";
    return providerKeySet ? "error" : "not_connected";
  };
  const providerStatusKm = (providerStatus: ProviderStatus) =>
    providerStatus === "connected"
      ? t("settings", "connected")
      : providerStatus === "error"
        ? t("settings", "hasProblem")
        : t("settings", "notConnected");

  return (
    <div className="page-enter">
      <PageHeader
        eyebrow="ប្រព័ន្ធ"
        title="ការកំណត់"
        description="កំណត់ AI provider, API keys, សំឡេង TTS និងជម្រើស Refine។ ការកំណត់អនុវត្តលើគម្រោងថ្មី។"
        actions={
          <>
            <button onClick={testConnection} disabled={testing} className="btn btn-ghost btn-sm">
              {testing ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              <span className="font-khmer">តេស្តការភ្ជាប់</span>
            </button>
            <button onClick={save} disabled={saving || !hasUnsavedChanges} className="btn btn-primary btn-sm">
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              <span className="font-khmer">{saving ? "កំពុងរក្សាទុក…" : hasUnsavedChanges ? "រក្សាទុកការកែប្រែ" : "បានរក្សាទុក"}</span>
            </button>
          </>
        }
      />

      <div className="grid gap-5 xl:grid-cols-[1.35fr_1fr]">
        <div className="space-y-5">
          <div className="panel p-5">
            <div className="flex items-center gap-2">
              <Layers size={14} className="text-cyan-300" />
              <span className="font-khmer text-[13.5px] font-medium text-white/75">ទីតាំងឯកសារបណ្ដោះអាសន្ន</span>
            </div>
            <p className="mt-2 font-khmer text-[12px] leading-relaxed text-white/40">
              វីដេអូដើម និងឯកសារដំណើរការនឹងប្រើថតនេះបណ្ដោះអាសន្ន។ ជ្រើសថាសដែលមានទំហំគ្រប់គ្រាន់។ ពេលការងាររួចរាល់ អ្នកអាចជ្រើសកន្លែងរក្សាទុកឯកសារចុងក្រោយបាន។
            </p>
            <label className="mt-4 block font-khmer text-[12px] text-white/50">ថតសម្រាប់ដំណើរការឯកសារ</label>
            <div className="mt-1.5 flex gap-2">
              <input value={form.temp_dir || ""} onChange={(event) => update("temp_dir", event.target.value)} placeholder="C:\\Users\\You\\AppData\\Local\\Temp\\CamDubTemp" className="input min-w-0 flex-1" />
              <button onClick={() => setBrowseOpen(true)} className="btn btn-ghost shrink-0 font-khmer" type="button"><FolderOpen size={15} /><span>ជ្រើសថាស</span></button>
            </div>
            <p className="mt-1 font-khmer text-[11px] text-white/30">ជ្រើសថាស រកមើលថត ឬបង្កើតថត CamDubTemp ដោយចុចម្ដង។</p>
            {storage && <p className="mt-2 break-all font-khmer text-[11px] text-white/35">ទំនេរ {(storage.free_bytes / 1024 ** 3).toFixed(1)} GB · កំពុងប្រើ {(storage.used_bytes / 1024 ** 3).toFixed(2)} GB</p>}
            {storage && !storage.writable && <p role="alert" className="mt-2 rounded-lg border border-rose-400/20 bg-rose-400/[0.05] px-3 py-2 font-khmer text-[12px] leading-relaxed text-rose-200/85">ថតបណ្ដោះអាសន្ននេះមិនមានទៀត ឬគ្មានសិទ្ធិសរសេរ។ សូមជ្រើសថតផ្សេង។ អ្នកនៅតែអាចរក្សាទុកការកំណត់ផ្សេងៗបាន។</p>}
            <label className="mt-4 flex cursor-pointer items-start gap-2 font-khmer text-[12px] text-white/55">
              <input type="checkbox" checked={Boolean(form.delete_after_download)} onChange={(event) => update("delete_after_download", event.target.checked)} className="mt-0.5 h-4 w-4 accent-emerald-400" />
              លុបឯកសារបណ្ដោះអាសន្ន បន្ទាប់ពីរក្សាទុកឯកសារចុងក្រោយបានជោគជ័យ
            </label>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className="font-khmer text-[11px] text-white/45">សម្អាតឯកសារចាស់ក្រោយ (ម៉ោង)<input type="number" min={1} max={720} value={form.retention_hours ?? 24} onChange={(event) => update("retention_hours", Number(event.target.value))} className="input mt-1 h-9 py-0" /></label>
              <label className="font-khmer text-[11px] text-white/45">ទំហំ upload អតិបរមា (MB), 0 = គ្មានកំណត់<input type="number" min={0} value={form.max_source_mb ?? 4096} onChange={(event) => update("max_source_mb", Number(event.target.value))} className="input mt-1 h-9 py-0" /></label>
            </div>
            <button disabled={cleaning} onClick={cleanTemporaryFiles} className="btn btn-ghost btn-sm mt-4 w-full">
              {cleaning ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
              <span className="font-khmer">សម្អាតឥឡូវនេះ (រក្សាទុកអត្ថបទគម្រោង)</span>
            </button>
          </div>

          <div id="ai-provider" className="panel scroll-mt-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="grid h-9 w-9 place-items-center rounded-xl border border-emerald-400/25 bg-emerald-400/10 text-emerald-300">
                  <Sparkles size={16} />
                </div>
                <div>
                  <div className="font-khmer text-[13px] font-medium leading-[1.7] text-white/85">
                    {t("settings", "aiProvider")} <span className="text-white/50">/ {t("settings", "aiProviderEn")}</span> — បកប្រែ &amp; Refine
                  </div>
                  <div className="font-khmer text-[12px] leading-[1.7] text-white/40">
                    {t("settings", "aiProviderDesc")}
                  </div>
                </div>
              </div>
              <span className={cn("chip text-[11px]", status?.llm_live ? "chip-jade" : "chip-gold")}>
                <span className="dot" />
                {llmStatusLabel}
              </span>
            </div>

            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              {PROVIDERS.map((provider) => {
                const Icon = provider.icon;
                const active = form.llm_provider === provider.id;
                return (
                  <button
                    key={provider.id}
                    onClick={() => chooseProvider(provider.id)}
                    className={cn(
                      "group relative overflow-hidden rounded-2xl border p-3.5 text-left transition-all",
                      active
                        ? "border-emerald-400/35 bg-emerald-400/[0.07]"
                        : "border-white/[0.07] bg-white/[0.02] hover:border-white/15 hover:bg-white/[0.04]"
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Icon size={16} className={provider.tone} />
                        <span className="text-[13px] font-medium text-white/85">
                          {provider.name}
                        </span>
                      </div>
                      <span
                        className={cn(
                          "grid h-4 w-4 place-items-center rounded-full border",
                          active
                            ? "border-emerald-400 bg-emerald-400 text-black"
                            : "border-white/15"
                        )}
                      >
                        {active && <Check size={9} strokeWidth={3} />}
                      </span>
                    </div>
                    <div className="mt-1.5 font-khmer text-[12px] leading-relaxed text-white/40">
                      {provider.desc}
                    </div>
                    <span className="mt-2 inline-flex rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[11px] text-white/40">
                      {provider.badge}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="mt-5 rounded-2xl border border-white/[0.07] bg-black/20 p-3.5">
              <div className="font-khmer text-[12.5px] font-medium leading-[1.7] text-white/75">
                {t("settings", "priority")}
              </div>
              <p className="mt-1 font-khmer text-[11.5px] leading-[1.7] text-white/40">
                {t("settings", "priorityHint")}
              </p>
              <div className="mt-2.5 space-y-2">
                {providerPriority.map((providerId, index) => {
                  const info = PROVIDERS.find((item) => item.id === providerId);
                  const providerStatus = providerStatusFor(providerId);
                  const test = providerTests[providerId];
                  const testing = testingProvider === providerId;
                  return (
                    <div
                      key={providerId}
                      className="flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5"
                    >
                      <span className="text-[12px] font-semibold text-white/60">{index + 1}</span>
                      <span className="font-khmer text-[12.5px] leading-[1.7] text-white/80">
                        {info?.name ?? providerId}
                      </span>
                      <span
                        className={cn(
                          "chip text-[11px]",
                          providerStatus === "connected"
                            ? "chip-jade"
                            : providerStatus === "error"
                              ? "chip-rose"
                              : "chip-gold"
                        )}
                      >
                        {providerStatusKm(providerStatus)}
                      </span>
                      <span className="ml-auto flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => moveProvider(providerId, -1)}
                          disabled={index === 0}
                          aria-label={t("settings", "moveUp")}
                          className="grid h-7 w-7 place-items-center rounded-lg border border-white/10 text-white/60 hover:text-white disabled:opacity-30"
                        >
                          <ArrowUp size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveProvider(providerId, 1)}
                          disabled={index === providerPriority.length - 1}
                          aria-label={t("settings", "moveDown")}
                          className="grid h-7 w-7 place-items-center rounded-lg border border-white/10 text-white/60 hover:text-white disabled:opacity-30"
                        >
                          <ArrowDown size={13} />
                        </button>
                        {providerId !== "demo" ? (
                          <button
                            type="button"
                            onClick={() => void testProviderNow(providerId)}
                            disabled={testing}
                            className="btn btn-soft btn-sm"
                          >
                            {testing ? <Loader2 size={13} className="animate-spin" /> : null}
                            <span className="font-khmer">
                              {testing ? t("settings", "testingKey") : t("settings", "testKey")}
                            </span>
                          </button>
                        ) : null}
                      </span>
                      {test ? (
                        <div
                          className={cn(
                            "w-full font-khmer text-[11.5px] leading-[1.7]",
                            test.ok ? "text-emerald-200/80" : "text-rose-200/80"
                          )}
                        >
                          {test.message_km}
                          {test.model_used ? ` · ${t("settings", "modelUsed")}: ${test.model_used}` : ""}
                          {test.latency_ms != null ? ` · ${test.latency_ms}ms` : ""}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="mt-5 space-y-4">
              <div>
                <label className="mb-1.5 block font-khmer text-[12px] text-white/50">
                  ឈ្មោះ Model
                </label>
                <input
                  value={form.llm_model}
                  onChange={(event) => update("llm_model", event.target.value)}
                  placeholder={MODEL_HINT[form.llm_provider]}
                  className="input"
                />
              </div>

              {form.llm_provider === "gemini" && (
                <div>
                  <label className="mb-1.5 flex items-center justify-between font-khmer text-[12px] text-white/50">
                    <span className="flex items-center gap-1.5">
                      Gemini API key
                      {form.gemini_api_key_set && (
                        <span className="rounded-full border border-emerald-400/25 bg-emerald-400/10 px-1.5 py-0.5 text-[10px] text-emerald-300">
                          បានរក្សាទុក
                        </span>
                      )}
                    </span>
                    <span className="text-[11px] text-emerald-300/60">aistudio.google.com</span>
                  </label>
                  <div className="relative">
                    <input
                      type={showKeys.gemini ? "text" : "password"}
                      value={form.gemini_api_key}
                      onChange={(event) => update("gemini_api_key", event.target.value)}
                      placeholder={
                        form.gemini_api_key_set ? "រក្សាទុករួច — បញ្ចូលថ្មីដើម្បីជំនួស" : "AIza..."
                      }
                      className="input pr-10"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button
                      onClick={() => setShowKeys((current) => ({ ...current, gemini: !current.gemini }))}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-white/35 hover:text-white"
                      aria-label="បង្ហាញ key"
                    >
                      {showKeys.gemini ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                  {form.gemini_api_key_set && !form.gemini_api_key ? (
                    <p className="mt-1.5 font-khmer text-[11px] leading-[1.7] text-emerald-300/70">
                      {t("settings", "keySavedMasked")}
                    </p>
                  ) : null}
                  <label className="mt-3 block font-khmer text-[12px] text-white/50">
                    Google Cloud quota project ID (optional)
                  </label>
                  <input
                    value={form.gemini_quota_project}
                    onChange={(event) => update("gemini_quota_project", event.target.value)}
                    placeholder="my-google-cloud-project"
                    className="input mt-1"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <p className="mt-1 font-khmer text-[11px] leading-[1.7] text-white/40">
                    Sends x-goog-user-project with Gemini requests. The project must have Gemini API enabled and grant this caller Service Usage Consumer.
                  </p>
                </div>
              )}

              {form.llm_provider === "claude" && (
                <div>
                  <label className="mb-1.5 flex items-center justify-between font-khmer text-[12px] text-white/50">
                    <span className="flex items-center gap-1.5">
                      Claude API key
                      {form.claude_api_key_set && (
                        <span className="rounded-full border border-emerald-400/25 bg-emerald-400/10 px-1.5 py-0.5 text-[10px] text-emerald-300">
                          បានរក្សាទុក
                        </span>
                      )}
                    </span>
                    <span className="text-[11px] text-gold-400/60">គិតតាម token</span>
                  </label>
                  <div className="relative">
                    <input
                      type={showKeys.claude ? "text" : "password"}
                      value={form.claude_api_key}
                      onChange={(event) => update("claude_api_key", event.target.value)}
                      placeholder={
                        form.claude_api_key_set ? "រក្សាទុករួច — បញ្ចូលថ្មីដើម្បីជំនួស" : "sk-ant-..."
                      }
                      className="input pr-10"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button
                      onClick={() => setShowKeys((current) => ({ ...current, claude: !current.claude }))}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-white/35 hover:text-white"
                      aria-label="បង្ហាញ key"
                    >
                      {showKeys.claude ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                  {form.claude_api_key_set && !form.claude_api_key ? (
                    <p className="mt-1.5 font-khmer text-[11px] leading-[1.7] text-emerald-300/70">
                      {t("settings", "keySavedMasked")}
                    </p>
                  ) : null}
                </div>
              )}

              {form.llm_provider === "ollama" && (
                <div>
                  <label className="mb-1.5 block font-khmer text-[12px] text-white/50">
                    {t("settings", "ollamaUrl")}
                  </label>
                  <input
                    value={form.ollama_url}
                    onChange={(event) => update("ollama_url", event.target.value)}
                    placeholder="http://127.0.0.1:11434"
                    className="input"
                    spellCheck={false}
                  />
                  <label className="mb-1.5 mt-3 block font-khmer text-[12px] text-white/50">
                    {t("settings", "ollamaModel")}
                  </label>
                  <select
                    value={OLLAMA_MODELS.includes(form.llm_model) ? form.llm_model : "custom"}
                    onChange={(event) => {
                      if (event.target.value !== "custom") update("llm_model", event.target.value);
                    }}
                    className="select"
                  >
                    {OLLAMA_MODELS.map((model) => (
                      <option key={model} value={model}>
                        {model}
                      </option>
                    ))}
                    <option value="custom">ផ្ទាល់ខ្លួន… (កែក្នុងប្រអប់ «ឈ្មោះ Model» ខាងលើ)</option>
                  </select>
                </div>
              )}

              {form.llm_provider === "nllb" && (
                <div>
                  <label className="mb-1.5 block font-khmer text-[12px] text-white/50">
                    NLLB Model (មិនបាច់ key)
                  </label>
                  <select
                    value={NLLB_MODELS.includes(form.nllb_model) ? form.nllb_model : "custom"}
                    onChange={(event) => {
                      if (event.target.value !== "custom") update("nllb_model", event.target.value);
                    }}
                    className="select"
                  >
                    {NLLB_MODELS.map((model) => (
                      <option key={model} value={model}>
                        {model}
                      </option>
                    ))}
                    <option value="custom">ផ្ទាល់ខ្លួន… (កែក្នុងប្រអប់ខាងក្រោម)</option>
                  </select>
                  <input
                    value={form.nllb_model}
                    onChange={(event) => update("nllb_model", event.target.value)}
                    placeholder="facebook/nllb-200-distilled-600M"
                    className="input mt-2"
                    spellCheck={false}
                  />
                  <p className="mt-1.5 font-khmer text-[11px] leading-[1.7] text-white/40">
                    600M = លឿនបំផុត (ទាញយក ~2.4GB) · 1.3B = ល្អបំផុតដែលបានសាក
                    (ទាញយក ~5.1GB, RAM ~6GB) · 3.3B = ទាញយក ~17.6GB, ត្រូវ RAM 16GB។
                    លើកដំបូងត្រូវការ internet ដើម្បីទាញយក model។
                  </p>
                </div>
              )}

              {form.llm_provider === "demo" && (
                <div className="flex items-start gap-2 rounded-xl border border-emerald-400/20 bg-emerald-400/[0.05] px-3 py-2.5">
                  <ShieldCheck size={14} className="mt-0.5 shrink-0 text-emerald-300" />
                  <p className="font-khmer text-[12.5px] leading-relaxed text-emerald-100/65">
                    Demo engine ប្រើ bilingual script ក្នុងម៉ាស៊ីន។ គ្មានទិន្នន័យចេញក្រៅ
                    និងមិនត្រូវការ API key។
                  </p>
                </div>
              )}

              <div className="flex items-start gap-2 rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2.5">
                <Zap size={13} className="mt-0.5 shrink-0 text-cyan-300" />
                <p className="font-khmer text-[12.5px] leading-relaxed text-white/50">
                  ប្រសិនបើ key មិនត្រឹមត្រូវ ឬ provider មិនអាចភ្ជាប់បាន pipeline នឹងផ្អាកនៅ
                  ជំហានបកប្រែ ហើយរក្សាទុកការងារដែលបានធ្វើរួច។ អ្នកអាចកែ key រួចចុច
                  «បន្ត» នៅទំព័រដំណើរការ។
                </p>
              </div>

              {testResult && (
                <div
                  className={cn(
                    "rounded-xl border px-3 py-2.5",
                    testResult.ok
                      ? "border-emerald-400/25 bg-emerald-400/[0.06]"
                      : "border-rose-400/25 bg-rose-400/[0.06]"
                  )}
                >
                  <div className="flex items-center justify-between gap-2 font-khmer text-[12.5px]">
                    <span className={testResult.ok ? "text-emerald-200" : "text-rose-200"}>
                      {testResult.message_km}
                    </span>
                    <span className="text-[11px] text-white/35">{testResult.latency_ms}ms</span>
                  </div>
                  {testResult.reply_preview && (
                    <div className="mt-1 line-clamp-2 font-khmer text-[11.5px] text-white/40">
                      {testResult.reply_preview}
                    </div>
                  )}
                </div>
              )}

              <div className="rounded-xl border border-white/[0.06] bg-black/20 p-3">
                <div className="flex items-center gap-2 font-khmer text-[12px] text-white/55">
                  <Zap size={12} className="text-cyan-300" />
                  ការកំណត់បច្ចេកទេស (សម្រាប់ API ឥតគិតថ្លៃ)
                </div>
                <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-[10.5px] text-white/35">Requests/min</label>
                    <input
                      type="number"
                      min={1}
                      max={600}
                      value={form.llm_rpm ?? 12}
                      onChange={(event) => update("llm_rpm", Number(event.target.value))}
                      className="input h-9 py-0 text-[12px]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10.5px] text-white/35">Burst</label>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={form.llm_burst ?? 3}
                      onChange={(event) => update("llm_burst", Number(event.target.value))}
                      className="input h-9 py-0 text-[12px]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10.5px] text-white/35">Retries</label>
                    <input
                      type="number"
                      min={1}
                      max={8}
                      value={form.llm_retries ?? 4}
                      onChange={(event) => update("llm_retries", Number(event.target.value))}
                      className="input h-9 py-0 text-[12px]"
                    />
                  </div>
                </div>
                <label className="mt-2.5 flex cursor-pointer items-center gap-2 font-khmer text-[12px] text-white/55">
                  <input
                    type="checkbox"
                    checked={form.llm_cache ?? true}
                    onChange={(event) => update("llm_cache", event.target.checked)}
                    className="h-4 w-4 accent-emerald-400"
                  />
                  រក្សាទុកលទ្ធផលបកប្រែក្នុងម៉ាស៊ីន (cache)
                </label>
              </div>
            </div>
          </div>

          <div className="panel p-5">
            <div className="flex items-center gap-2.5">
              <div className="grid h-9 w-9 place-items-center rounded-xl border border-cyan-400/25 bg-cyan-400/10 text-cyan-300">
                <Volume2 size={16} />
              </div>
              <div>
                <div className="font-khmer text-[13px] font-medium text-white/85">សំឡេង Khmer TTS</div>
                <div className="text-[12px] text-white/40">ប្រើក្នុងដំណាក់កាលបង្កើតសំឡេង</div>
              </div>
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block font-khmer text-[12px] text-white/50">
                  TTS Provider
                </label>
                <select
                  value={form.tts_provider}
                  onChange={(event) => update("tts_provider", event.target.value)}
                  className="select"
                >
                  <option value="edge">Edge TTS (ឥតគិតថ្លៃ)</option>
                  <option value="demo">Demo tone (offline)</option>
                  <option value="mms">Meta MMS (local)</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block font-khmer text-[12px] text-white/50">
                  Auto-refine
                </label>
                <button
                  onClick={() => update("auto_refine", !form.auto_refine)}
                  className={cn(
                    "flex h-[42px] w-full items-center justify-between rounded-xl border px-3 transition-all",
                    form.auto_refine
                      ? "border-emerald-400/30 bg-emerald-400/[0.07]"
                      : "border-white/[0.07] bg-white/[0.02]"
                  )}
                >
                  <span className="font-khmer text-[12.5px] text-white/65">
                    {form.auto_refine ? "បើក" : "បិទ"}
                  </span>
                  <span
                    className={cn(
                      "relative h-5 w-9 rounded-full border transition-all",
                      form.auto_refine
                        ? "border-emerald-400/50 bg-emerald-400/25"
                        : "border-white/15 bg-white/[0.04]"
                    )}
                  >
                    <span
                      className={cn(
                        "absolute top-[2px] h-3.5 w-3.5 rounded-full transition-all",
                        form.auto_refine
                          ? "left-[18px] bg-emerald-300"
                          : "left-[2px] bg-white/30"
                      )}
                    />
                  </span>
                </button>
              </div>
              <div>
                <label className="mb-1.5 block font-khmer text-[12px] text-white/50">
                  សំឡេងប្រុស
                </label>
                <select
                  value={form.tts_voice_male}
                  onChange={(event) => update("tts_voice_male", event.target.value)}
                  className="select"
                >
                  {meta.voices.map((voice) => (
                    <option key={voice.id} value={voice.id}>
                      {voice.name} — {voice.tone}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1.5 block font-khmer text-[12px] text-white/50">
                  សំឡេងស្រី
                </label>
                <select
                  value={form.tts_voice_female}
                  onChange={(event) => update("tts_voice_female", event.target.value)}
                  className="select"
                >
                  {meta.voices.map((voice) => (
                    <option key={voice.id} value={voice.id}>
                      {voice.name} — {voice.tone}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-400/20 bg-amber-400/[0.05] px-3 py-2.5">
              <Mic2 size={13} className="mt-0.5 shrink-0 text-amber-300" />
              <p className="font-khmer text-[12.5px] leading-relaxed text-amber-100/60">
                edge-tts ជា library មិនផ្លូវការ។ ប្រសិនបើសេវាមិនអាចប្រើបាន ដំណាក់កាល TTS
                នឹងរាយការណ៍កំហុស ហើយអ្នកអាចសាកម្តងទៀតបាន។
              </p>
            </div>
          </div>
          <div className="panel p-5">
            <div className="flex items-center gap-2.5">
              <div className="grid h-9 w-9 place-items-center rounded-xl border border-violet-400/25 bg-violet-400/10 text-violet-300">
                <Cpu size={16} />
              </div>
              <div>
                <div className="font-khmer text-[13px] font-medium text-white/85">
                  ការស្តាប់សំឡេង (Whisper)
                </div>
                <div className="text-[12px] text-white/35">
                  faster-whisper ដំណើរការក្នុងម៉ាស៊ីន — គ្មានទិន្នន័យចេញក្រៅ
                </div>
              </div>
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              <div>
                <label className="mb-1.5 block font-khmer text-[12px] text-white/45">Model</label>
                <select
                  value={form.stt_model}
                  onChange={(event) => update("stt_model", event.target.value)}
                  className="select"
                >
                  {["tiny", "base", "small", "medium", "large-v3"].map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1.5 block font-khmer text-[12px] text-white/45">Device</label>
                <select
                  value={form.stt_device}
                  onChange={(event) => update("stt_device", event.target.value)}
                  className="select"
                >
                  <option value="auto">auto</option>
                  <option value="cpu">cpu</option>
                  <option value="cuda">cuda</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block font-khmer text-[12px] text-white/45">Compute</label>
                <select
                  value={form.stt_compute}
                  onChange={(event) => update("stt_compute", event.target.value)}
                  className="select"
                >
                  <option value="auto">auto</option>
                  <option value="int8">int8</option>
                  <option value="float16">float16</option>
                  <option value="float32">float32</option>
                </select>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2.5">
              <div>
                <div className="font-khmer text-[12px] text-white/60">
                  តម្រូវឱ្យគ្របដណ្តប់ 100% មុននាំចេញ
                </div>
                <div className="text-[11px] text-white/30">
                  បិទ = អនុញ្ញាតឱ្យនាំចេញតែពេលអ្នកបញ្ជាក់ដោយដៃ
                </div>
              </div>
              <button
                onClick={() => update("require_coverage", !form.require_coverage)}
                className={cn(
                  "relative h-6 w-11 shrink-0 rounded-full border transition-all",
                  form.require_coverage
                    ? "border-emerald-400/50 bg-emerald-400/25"
                    : "border-white/15 bg-white/[0.04]"
                )}
                aria-pressed={form.require_coverage}
              >
                <span
                  className={cn(
                    "absolute top-[3px] h-4 w-4 rounded-full transition-all",
                    form.require_coverage ? "left-[22px] bg-emerald-300" : "left-[3px] bg-white/30"
                  )}
                />
              </button>
            </div>
          </div>
        </div>

        <div className="space-y-5">
          <div className="panel p-5">
            <div className="flex items-center gap-2">
              <Settings2 size={14} className="text-emerald-300" />
              <span className="font-khmer text-[13.5px] font-medium text-white/75">
                របៀបដាក់ AI key
              </span>
            </div>
            <div className="mt-3 space-y-3 font-khmer text-[12px] leading-relaxed text-white/50">
              <div>
                <div className="font-semibold text-white/75">Gemini (ឥតគិតថ្លៃ)</div>
                <ol className="mt-1 list-decimal space-y-0.5 pl-4">
                  <li>បើក aistudio.google.com រួចចូលដោយគណនី Google។</li>
                  <li>ចុច “Get API key” បង្កើត key ថ្មី។</li>
                  <li>ចម្លង key មកបិទភ្ជាប់ក្នុងប្រអប់ Gemini API key ខាងឆ្វេង។</li>
                  <li>ជ្រើស provider “Google Gemini” រួចចុច «តេស្តការភ្ជាប់»។</li>
                </ol>
              </div>
              <div>
                <div className="font-semibold text-white/75">Ollama (offline)</div>
                <ol className="mt-1 list-decimal space-y-0.5 pl-4">
                  <li>ដំឡើងពី ollama.com សម្រាប់ Windows។</li>
                  <li>
                    បើក Terminal រួចរត់៖
                    <code className="mt-1 block rounded bg-black/40 px-2 py-1 text-[11px] text-emerald-200">
                      ollama pull qwen2.5:7b
                    </code>
                    <code className="mt-1 block rounded bg-black/40 px-2 py-1 text-[11px] text-emerald-200">
                      ollama serve
                    </code>
                  </li>
                  <li>ជ្រើស provider “Ollama (Local)” និង URL http://127.0.0.1:11434។</li>
                </ol>
              </div>
              <div className="rounded-lg border border-amber-400/20 bg-amber-400/[0.05] px-2.5 py-2 text-amber-100/65">
                “មិនអាចភ្ជាប់បាន” មានន័យថា key ខុស/ផុតកំណត់ ឬ Ollama មិនបានរត់។
                គម្រោងនឹងផ្អាកនៅជំហានបកប្រែ ហើយអ្នកអាចបន្តវិញបាន។
              </div>
              <p className="text-white/35">
                មិនមាន key? អ្នកនៅតែចាប់ផ្តើមគម្រោងបាន — pipeline នឹងផ្អាកនៅជំហានបកប្រែ។
              </p>
            </div>
          </div>

          <div className="panel relative overflow-hidden p-5">
            <div className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full bg-emerald-400/10 blur-3xl" />
            <div className="flex items-center gap-2">
              <Layers size={14} className="text-emerald-300" />
              <span className="eyebrow text-[11px]">System status</span>
            </div>
            <h3 className="mt-2 font-khmer text-[17px] font-medium text-white/90">ស្ថានភាពប្រព័ន្ធ</h3>

            <div className="mt-4 space-y-2">
              {[
                {
                  label: "LLM",
                  value: activeProvider?.name || form.llm_provider,
                  ok: llmNetworkLive,
                  hint: llmStatusHint,
                },
                {
                  label: "Whisper",
                  value: health?.faster_whisper ? "រកឃើញ" : "មិនរកឃើញ",
                  ok: Boolean(health?.faster_whisper),
                  hint: form.stt_model,
                },
                {
                  label: "Whisper GPU",
                  value: health?.checks?.stt_cuda
                    ? health.checks.stt_cuda.ok
                      ? "CUDA"
                      : "CPU mode"
                    : "ពិនិត្យ…",
                  ok: Boolean(health?.checks?.stt_cuda?.ok),
                  hint: health?.checks?.stt_cuda?.detail || "GPU acceleration optional",
                },
                {
                  label: "Edge TTS",
                  value: health?.edge_tts ?? status?.edge_tts ? "អាចប្រើបាន" : "មិនមាន",
                  ok: Boolean(health?.edge_tts ?? status?.edge_tts),
                  hint: "សំឡេងខ្មែរ",
                },
                {
                  label: "FFmpeg",
                  value: health?.ffmpeg ?? status?.ffmpeg ? "រកឃើញ" : "មិនរកឃើញ",
                  ok: Boolean(health?.ffmpeg ?? status?.ffmpeg),
                  hint: "កាត់ និងនាំចេញ MP4",
                },
                {
                  label: "FFprobe",
                  value: health?.ffprobe ? "រកឃើញ" : "មិនរកឃើញ",
                  ok: Boolean(health?.ffprobe),
                  hint: health?.ffprobe ? "ពិនិត្យ metadata" : "ស្រេចចិត្ត — FFmpeg ជំនួស",
                },
                {
                  label: "yt-dlp",
                  value: health?.ytdlp ? "រកឃើញ" : "មិនរកឃើញ",
                  ok: Boolean(health?.ytdlp),
                  hint: "ទាញយកតំណ",
                },
              ].map((item) => (
                <div
                  key={item.label}
                  className="flex items-center gap-3 rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2.5"
                >
                  <span
                    className={cn(
                      "h-2 w-2 rounded-full",
                      item.ok
                        ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]"
                        : "bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.6)]"
                    )}
                  />
                  <div className="flex-1">
                    <div className="text-[12.5px] text-white/60">{item.label}</div>
                    <div className="text-[11px] text-white/30">{item.hint}</div>
                  </div>
                  <span className="font-khmer text-[12px] text-white/65">{item.value}</span>
                </div>
              ))}
            </div>

            <button onClick={testConnection} disabled={testing} className="btn btn-ghost btn-sm mt-4 w-full">
              {testing ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              <span className="font-khmer">ពិនិត្យឡើងវិញ</span>
            </button>
          </div>

          <div className="panel p-5">
            <div className="flex items-center gap-2">
              <ShieldCheck size={14} className="text-cyan-300" />
              <span className="font-khmer text-[13.5px] font-medium text-white/75">ឯកជនភាព</span>
            </div>
            <ul className="mt-3 space-y-2.5">
              {[
                "API keys រក្សាទុកក្នុង SQLite ម៉ាស៊ីនរបស់អ្នក",
                "ឯកសារវីដេអូមិនចេញក្រៅឡើយ",
                "របៀបសាកល្បង (Demo) ដំណើរការ offline ទាំងស្រុង",
                "អាចបិទ TTS ខាងក្រៅ ដោយជ្រើស demo tone",
              ].map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <Check size={12} className="mt-0.5 shrink-0 text-emerald-400" />
                  <span className="font-khmer text-[12.5px] leading-relaxed text-white/45">{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="panel p-5">
            <div className="flex items-center gap-2">
              <Settings2 size={14} className="text-gold-400" />
              <span className="font-khmer text-[13.5px] font-medium text-white/75">ជំនួយ</span>
            </div>
            <p className="mt-2 font-khmer text-[12.5px] leading-relaxed text-white/40">
              ត្រូវការជំនួយអំពីការដំឡើង backend ឬ API keys? សូមអាន README
              នៅ root គម្រោង ឬពិនិត្យ logs របស់ server។
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <span className="chip text-[11px]">FastAPI</span>
              <span className="chip text-[11px]">Next.js 14</span>
              <span className="chip text-[11px]">SQLite</span>
              <span className="chip text-[11px]">Edge TTS</span>
            </div>
            <div className="mt-4 flex items-center justify-between rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2.5">
              <div className="flex items-center gap-2">
                <BadgeCheck size={13} className="text-emerald-400" />
                <span className="font-khmer text-[12.5px] text-white/55">CamDub Studio v1.0</span>
              </div>
              <Link href="/" className="text-[12px] text-emerald-300/75 hover:text-emerald-200">
                ត្រឡប់ទៅផ្ទះ
              </Link>
            </div>
          </div>
        </div>
      </div>
      {browseOpen && <StorageFolderPicker
        initialPath={form.temp_dir || storage?.temp_dir || ""}
        onClose={() => setBrowseOpen(false)}
        onChoose={(path) => void chooseTemporaryFolder(path)}
      />}
    </div>
  );
}
