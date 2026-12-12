"use client";

import type { ReactNode } from "react";
import {
  AlertTriangle,
  BookOpen,
  Captions,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleStop,
  Clapperboard,
  Download,
  ExternalLink,
  FileText,
  Film,
  FolderOpen,
  Gauge,
  Image as ImageIcon,
  Languages,
  Layers,
  ListVideo,
  Loader2,
  Magnet,
  Mic,
  Monitor,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Scissors,
  Settings,
  ShieldCheck,
  Sparkles,
  Split,
  Trash2,
  Type,
  Undo2,
  Redo2,
  Users,
  Volume2,
  X,
} from "lucide-react";
import type { EditorCounts } from "@/lib/editorCounts";
import { EDITOR_COUNT_DEFS, EDITOR_COUNT_OVERLAP_NOTE } from "@/lib/editorCounts";
import type { EditorDesign } from "@/lib/editorDesign";
import type {
  PipelineSnapshot,
  ReferenceStageKey,
  ReferenceWorker,
} from "@/lib/editorPipeline";
import type { CopyrightCheck } from "@/lib/types";
import { cn } from "@/lib/utils";
import { KHMER_FONTS } from "./khmerFonts";

export type ReferenceSidebarAction =
  | "media"
  | "transcribe"
  | "translate"
  | "prompt"
  | "tts"
  | "export"
  | "pool"
  | "monitor"
  | "log";

export type ReferenceLeftTab = "all" | ReferenceStageKey | "lines";

const SIDEBAR_ITEMS: Array<{
  id: ReferenceSidebarAction;
  label: string;
  hint: string;
  icon: ReactNode;
}> = [
  { id: "media", label: "គម្រោង", hint: "Media — Projects list", icon: <ListVideo size={18} /> },
  { id: "transcribe", label: "ស្តាប់", hint: "Transcribe — processing stages", icon: <Mic size={18} /> },
  { id: "translate", label: "បកប្រែ", hint: "Translate — processing stages", icon: <Languages size={18} /> },
  { id: "prompt", label: "ពាក្យ", hint: "Prompt — Glossary", icon: <BookOpen size={18} /> },
  { id: "tts", label: "សំឡេង", hint: "TTS — Voice monitor", icon: <Volume2 size={18} /> },
  { id: "export", label: "នាំចេញ", hint: "Export — full export page", icon: <Download size={18} /> },
  { id: "pool", label: "ក្រុម", hint: "Pool — workers", icon: <Users size={18} /> },
  { id: "monitor", label: "តាមដាន", hint: "Monitor — pipeline monitor", icon: <Monitor size={18} /> },
  { id: "log", label: "Log", hint: "Log — download project logs", icon: <FileText size={18} /> },
];

export function ReferenceSidebar({
  active,
  onAction,
  logBusy,
}: {
  active: ReferenceSidebarAction;
  onAction: (action: ReferenceSidebarAction) => void;
  logBusy?: boolean;
}) {
  return (
    <nav className="ref-sidebar" aria-label="CamDub Studio">
      <div className="ref-logo" title="CamDub Studio — AI Dubbing Studio" aria-hidden="true">
        CD
      </div>
      <div className="ref-sidebar-items">
        {SIDEBAR_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={cn("ref-sidebar-item", active === item.id && "is-active")}
            aria-pressed={active === item.id}
            aria-label={`${item.label} (${item.hint})`}
            title={item.hint}
            onClick={() => onAction(item.id)}
          >
            <span className="ref-sidebar-icon" aria-hidden="true">
              {item.id === "log" && logBusy ? (
                <Loader2 size={18} className="animate-spin" />
              ) : (
                item.icon
              )}
            </span>
            <span className="font-khmer">{item.label}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}

const STAGE_LABELS: Record<ReferenceStageKey, { km: string; en: string }> = {
  transcribe: { km: "ស្តាប់សំឡេង", en: "Transcribe" },
  translate: { km: "បកប្រែ", en: "Translate" },
  tts: { km: "សំឡេង", en: "TTS" },
  export: { km: "នាំចេញ", en: "Export" },
};

export function ReferenceTopBar({
  projectTitle,
  selectedStages,
  onToggleStage,
  onOpenOutput,
  onPause,
  pauseDisabled,
  pauseTitle,
  onStop,
  stopDisabled,
  onStart,
  startBusy,
  startDisabled,
  leftExtras,
}: {
  projectTitle: string;
  selectedStages: ReadonlySet<ReferenceStageKey>;
  onToggleStage: (stage: ReferenceStageKey) => void;
  onOpenOutput: () => void;
  onPause: () => void;
  pauseDisabled?: boolean;
  pauseTitle: string;
  onStop: () => void;
  stopDisabled?: boolean;
  onStart: () => void;
  startBusy?: boolean;
  startDisabled?: boolean;
  leftExtras?: ReactNode;
}) {
  return (
    <header className="ref-topbar">
      <div className="ref-brand" title={projectTitle}>
        <span className="ref-brand-name">
          CamDub <span>Studio</span>
        </span>
        <span className="ref-brand-sub">AI Dubbing Studio</span>
      </div>
      <div className="ref-topbar-extras">{leftExtras}</div>
      <div className="ref-topbar-actions">
        <button
          type="button"
          className="ref-btn"
          onClick={onOpenOutput}
          title="បើកលទ្ធផលវីដេអូ (Open Video Output — export page and downloads)"
        >
          <FolderOpen size={15} aria-hidden="true" />
          <span className="font-khmer">បើកលទ្ធផលវីដេអូ</span>
        </button>
        <div className="ref-stage-checks" role="group" aria-label="ជ្រើសដំណាក់កាល (Pipeline stages)">
          {(Object.keys(STAGE_LABELS) as ReferenceStageKey[]).map((stage) => (
            <label
              key={stage}
              className={cn("ref-stage-check", selectedStages.has(stage) && "is-checked")}
              title={`${STAGE_LABELS[stage].km} (${STAGE_LABELS[stage].en})`}
            >
              <input
                type="checkbox"
                checked={selectedStages.has(stage)}
                onChange={() => onToggleStage(stage)}
              />
              <span className="ref-check-box" aria-hidden="true">
                {selectedStages.has(stage) ? <Check size={12} strokeWidth={3} /> : null}
              </span>
              <span className="font-khmer">{STAGE_LABELS[stage].km}</span>
            </label>
          ))}
        </div>
        <button
          type="button"
          className="ref-btn"
          onClick={onPause}
          disabled={pauseDisabled}
          title={pauseTitle}
        >
          <Pause size={15} aria-hidden="true" />
          <span className="font-khmer">ផ្អាក</span>
        </button>
        <button
          type="button"
          className="ref-btn ref-btn-danger"
          onClick={onStop}
          disabled={stopDisabled}
          title="បញ្ឈប់ (Stop — cancel the running job)"
        >
          <CircleStop size={15} aria-hidden="true" />
          <span className="font-khmer">បញ្ឈប់</span>
        </button>
        <button
          type="button"
          className="ref-btn ref-btn-primary"
          onClick={onStart}
          disabled={startDisabled || startBusy}
          title="ចាប់ផ្តើម (Start selected stages)"
        >
          {startBusy ? (
            <Loader2 size={15} className="animate-spin" aria-hidden="true" />
          ) : (
            <Play size={15} aria-hidden="true" />
          )}
          <span className="font-khmer">ចាប់ផ្តើម</span>
        </button>
      </div>
    </header>
  );
}

export function ReferenceLeftTabs({
  value,
  onChange,
  total,
}: {
  value: ReferenceLeftTab;
  onChange: (tab: ReferenceLeftTab) => void;
  total: number;
}) {
  const tabs: Array<{ id: ReferenceLeftTab; label: string; hint: string }> = [
    { id: "all", label: "ទាំងអស់", hint: "All" },
    { id: "transcribe", label: "ស្តាប់", hint: "Transcribe" },
    { id: "translate", label: "បកប្រែ", hint: "Translate" },
    { id: "tts", label: "សំឡេង", hint: "TTS" },
    { id: "export", label: "នាំចេញ", hint: "Export" },
    { id: "lines", label: `បន្ទាត់ ${total}`, hint: "Lines — virtualized subtitle list" },
  ];
  return (
    <div className="ref-left-tabs" role="tablist" aria-label="Pipeline monitor និងបន្ទាត់">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={value === tab.id}
          className={cn("ref-left-tab font-khmer", value === tab.id && "is-active")}
          title={`${tab.label} (${tab.hint})`}
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

function stageStateLabel(status: PipelineSnapshot["stages"][number]["status"]) {
  switch (status) {
    case "done":
      return "រួចរាល់";
    case "working":
      return "កំពុងធ្វើ";
    case "paused":
      return "បានផ្អាក";
    case "failed":
      return "បរាជ័យ";
    case "stopped":
      return "បានបញ្ឈប់";
    default:
      return "រង់ចាំ";
  }
}

export function ReferenceMonitor({
  snapshot,
  counts,
  filter,
  onWorkerAction,
  onGenerateMissing,
  bulkGenerating,
  bulkGenDone,
  bulkGenTotal,
  pipelineControl,
}: {
  snapshot: PipelineSnapshot;
  counts: EditorCounts;
  filter: ReferenceLeftTab;
  onWorkerAction: (worker: ReferenceWorker) => void;
  onGenerateMissing: () => void;
  bulkGenerating: boolean;
  bulkGenDone: number;
  bulkGenTotal: number;
  pipelineControl?: ReactNode;
}) {
  const visibleStages =
    filter === "all" || filter === "lines"
      ? snapshot.stages
      : snapshot.stages.filter((stage) => stage.key === filter);
  const visibleWorkers =
    filter === "all" || filter === "lines"
      ? snapshot.workers
      : snapshot.workers.filter((worker) =>
          filter === "transcribe"
            ? worker.badge === "ASR"
            : filter === "translate"
              ? worker.badge === "LLM"
              : filter === "tts"
                ? worker.badge === "TTS"
                : worker.badge === "EXP",
        );
  const stats = [
    {
      value: `${snapshot.working}/${snapshot.workerTotal}`,
      label: "កំពុងធ្វើ",
      hint: "WORKING",
    },
    { value: String(snapshot.queue), label: "រង់ចាំសំឡេង", hint: "QUEUE — lines with no voice yet" },
    {
      value: `${snapshot.mediaDone}/${snapshot.mediaTotal}`,
      label: "វីដេអូរួច",
      hint: "MEDIA DONE — exported output",
    },
    { value: snapshot.rate, label: "ល្បឿន", hint: "RATE" },
    { value: snapshot.eta, label: "ពេលនៅសល់", hint: "ETA" },
    {
      value: String(snapshot.review),
      label: "ត្រូវពិនិត្យ",
      hint: `REVIEW — ${EDITOR_COUNT_DEFS.flagged}`,
    },
    { value: String(snapshot.errors), label: "កំហុស", hint: "ERRORS" },
    {
      value: `${counts.ready}/${counts.dialogueTotal}`,
      label: "សំឡេងរួច",
      hint: `READY — ${EDITOR_COUNT_DEFS.ready}\n${EDITOR_COUNT_OVERLAP_NOTE}`,
    },
  ];

  return (
    <div className="ref-monitor">
      <div className="ref-monitor-head">
        <span className="font-khmer">តាមដាន Pipeline</span>
        {pipelineControl}
      </div>
      <div className="ref-stats-grid">
        {stats.map((stat) => (
          <div key={stat.label} className="ref-stat" title={stat.hint}>
            <strong className="tabular-nums">{stat.value}</strong>
            <span className="font-khmer">{stat.label}</span>
          </div>
        ))}
      </div>

      <div
        className="ref-overall"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(snapshot.overallPct)}
        aria-label={`Pipeline ${Math.round(snapshot.overallPct)}%`}
      >
        <span style={{ width: `${snapshot.overallPct}%` }} />
        <b className="tabular-nums">{Math.round(snapshot.overallPct)}%</b>
      </div>

      <div className="ref-stage-cards">
        {visibleStages.map((stage) => (
          <article
            key={stage.key}
            className={cn("ref-stage-card", `is-${stage.status}`)}
            title={`${stage.labelKm} (${stage.labelEn}) · ${stage.detail}`}
          >
            <h3 className="font-khmer">{stage.labelKm}</h3>
            <p className="tabular-nums">
              <span className="font-khmer">{stageStateLabel(stage.status)}</span>
              <span>{stage.done}/{stage.total}</span>
            </p>
            <div className="ref-mini-progress" aria-hidden="true">
              <span style={{ width: `${stage.pct}%` }} />
            </div>
            <small className="tabular-nums">{Math.round(stage.pct)}%</small>
          </article>
        ))}
      </div>

      {(filter === "all" || filter === "lines") && (
        <section className="ref-connections" aria-label="ការតភ្ជាប់ម៉ាស៊ីន (Connections)">
          <div className="ref-section-head">
            <span className="font-khmer">ការតភ្ជាប់</span>
            <span className="tabular-nums">
              5 · {snapshot.activeConnections} កំពុងប្រើ
            </span>
          </div>
          <div className="ref-graph" aria-hidden="true">
            <span className="ref-graph-media">MEDIA</span>
            <span className="ref-graph-line" />
            <span className="ref-graph-nodes">
              {(
                [
                  ["ASR", snapshot.connections.asr],
                  ["LLM", snapshot.connections.llm],
                  ["TTS", snapshot.connections.tts],
                  ["GPU", snapshot.connections.gpu],
                ] as const
              ).map(([name, value]) => (
                <span
                  key={name}
                  className={cn("ref-graph-node", value.startsWith("1/") && "is-online")}
                >
                  <b>{name}</b>
                  <small className="tabular-nums">{value}</small>
                </span>
              ))}
            </span>
          </div>
        </section>
      )}

      <section className="ref-workers" aria-label="ក្រុមការងារ (Workers)">
        {visibleWorkers.map((worker) => (
          <div key={worker.id} className="ref-worker-row">
            <span
              className={cn(
                "ref-worker-dot",
                worker.status === "WORKING" && "is-working",
                worker.status === "DONE" && "is-done",
                worker.status === "FAILED" && "is-failed",
              )}
              aria-hidden="true"
            />
            <span className={cn("ref-worker-badge", `badge-${worker.badge.toLowerCase()}`)}>
              {worker.badge}
            </span>
            <span className="ref-worker-name" title={worker.name}>
              {worker.name}
            </span>
            <span className={cn("ref-worker-state", `state-${worker.status.toLowerCase()}`)}>
              {worker.status}
            </span>
            <span className="ref-worker-current font-khmer" title={worker.current}>
              {worker.current}
            </span>
            <button
              type="button"
              className="ref-icon-btn"
              onClick={() => onWorkerAction(worker)}
              title={
                worker.action === "settings"
                  ? "បើកការកំណត់ AI (AI settings — CamDub has no separate Gemini window)"
                  : worker.action === "processing"
                    ? "បើកទំព័រដំណើរការ (Processing page)"
                    : "ផ្ទុកទិន្នន័យឡើងវិញ (Refresh)"
              }
              aria-label={`${worker.name} — ${worker.action}`}
            >
              {worker.action === "settings" ? (
                <Settings size={14} />
              ) : worker.action === "processing" ? (
                <ExternalLink size={14} />
              ) : (
                <RefreshCw size={14} />
              )}
            </button>
          </div>
        ))}
      </section>

      {counts.missing > 0 && (
        <button
          type="button"
          className="ref-btn ref-btn-primary ref-monitor-generate"
          onClick={onGenerateMissing}
          disabled={bulkGenerating}
          title={`${EDITOR_COUNT_DEFS.missing}\n${EDITOR_COUNT_OVERLAP_NOTE}`}
        >
          {bulkGenerating ? (
            <Loader2 size={15} className="animate-spin" aria-hidden="true" />
          ) : (
            <Volume2 size={15} aria-hidden="true" />
          )}
          <span className="font-khmer">
            {bulkGenerating
              ? `កំពុងបង្កើតសំឡេង ${bulkGenDone}/${bulkGenTotal}`
              : `បង្កើតសំឡេងដែលខ្វះ ${counts.missing}`}
          </span>
        </button>
      )}
    </div>
  );
}

export interface ReferenceExportState {
  format: "bundle" | "mp4";
  burn: boolean;
  chinese: boolean;
  includeSource: boolean;
  quality: string;
  volume: number;
  cover: boolean;
  coverMode: "blur" | "solid";
  autoFix: boolean;
  exportAnyway: boolean;
}

type ExportLayer = "watermark" | "caption" | "logo" | "blur" | "overlay" | "sponsor";

export function ReferenceExportPanel({
  design,
  onDesignChange,
  state,
  onStateChange,
  onExport,
  onStopExport,
  exporting,
  exportStatus,
  exportLog,
  onOpenCaptions,
  onOpenExportPage,
  copyrightCheck,
  copyrightAcknowledged,
  onCopyrightAcknowledged,
}: {
  design: EditorDesign;
  onDesignChange: (patch: Partial<EditorDesign>) => void;
  state: ReferenceExportState;
  onStateChange: (patch: Partial<ReferenceExportState>) => void;
  onExport: () => void;
  onStopExport: () => void;
  exporting: boolean;
  exportStatus: string;
  exportLog: string[];
  onOpenCaptions: () => void;
  onOpenExportPage: () => void;
  copyrightCheck: CopyrightCheck | null;
  copyrightAcknowledged: boolean;
  onCopyrightAcknowledged: (value: boolean) => void;
}) {
  const watermarkOn =
    design.showLogo && Boolean(design.credit.trim()) && design.creatorMode !== "logo";
  const logoOn =
    design.showLogo && Boolean(design.logoData) && design.creatorMode !== "text";
  const overlayOn = design.showLogo && (Boolean(design.credit.trim()) || Boolean(design.logoData));

  const layers: Array<{
    id: ExportLayer;
    label: string;
    hint: string;
    icon: ReactNode;
    on: boolean;
    disabled?: boolean;
    toggle: () => void;
  }> = [
    {
      id: "watermark",
      label: "អក្សរសម្គាល់",
      hint: "Watermark — creator credit text (creator_credit)",
      icon: <Type size={15} />,
      on: watermarkOn,
      toggle: () => {
        if (watermarkOn) {
          onDesignChange(
            design.logoData
              ? { creatorMode: "logo" }
              : { showLogo: false },
          );
        } else if (design.credit.trim()) {
          onDesignChange({
            showLogo: true,
            creatorMode: design.logoData ? "logo_text" : "text",
          });
        }
      },
    },
    {
      id: "caption",
      label: "អត្ថបទរត់",
      hint: "Caption — burn Khmer subtitles (burn_subtitles)",
      icon: <Captions size={15} />,
      on: state.burn,
      toggle: () => onStateChange({ burn: !state.burn }),
    },
    {
      id: "logo",
      label: "រូប / Logo",
      hint: "Avatar / Logo — creator logo (logo_data)",
      icon: <ImageIcon size={15} />,
      on: logoOn,
      toggle: () => {
        if (!design.logoData) {
          onOpenCaptions();
          return;
        }
        if (logoOn) {
          onDesignChange(
            design.credit.trim()
              ? { creatorMode: "text" }
              : { showLogo: false },
          );
        } else {
          onDesignChange({
            showLogo: true,
            creatorMode: design.credit.trim() ? "logo_text" : "logo",
          });
        }
      },
    },
    {
      id: "blur",
      label: "បិទអក្សរដើម",
      hint: "Blur — cover original hard subtitles (cover_original + cover_mode=blur)",
      icon: <Layers size={15} />,
      on: state.cover && state.coverMode === "blur",
      toggle: () =>
        onStateChange(
          state.cover && state.coverMode === "blur"
            ? { cover: false }
            : { cover: true, coverMode: "blur", burn: true },
        ),
    },
    {
      id: "overlay",
      label: "ស្រទាប់លើ",
      hint: "Overlay — creator badge overlay (showLogo)",
      icon: <Sparkles size={15} />,
      on: overlayOn,
      toggle: () => {
        if (overlayOn) onDesignChange({ showLogo: false });
        else if (design.credit.trim() || design.logoData)
          onDesignChange({ showLogo: true });
        else onOpenCaptions();
      },
    },
    {
      id: "sponsor",
      label: "វីដេអូផ្សាយ",
      hint: "Sponsor Clip — no CamDub backend support yet",
      icon: <Clapperboard size={15} />,
      on: false,
      disabled: true,
      toggle: () => undefined,
    },
  ];

  return (
    <div className="ref-export-panel">
      <div className="ref-export-head">
        <h2 className="font-khmer">ជម្រើសនាំចេញ</h2>
        <button
          type="button"
          className="ref-link-btn font-khmer"
          onClick={onOpenExportPage}
          title="ទំព័រនាំចេញពេញលេញ (Full export page)"
        >
          ទំព័រពេញលេញ
          <ExternalLink size={13} aria-hidden="true" />
        </button>
      </div>

      <div className="ref-layer-grid">
        {layers.map((layer) => (
          <button
            key={layer.id}
            type="button"
            className={cn("ref-layer-card", layer.on && "is-on")}
            aria-pressed={layer.on}
            disabled={layer.disabled}
            title={layer.hint}
            onClick={layer.toggle}
          >
            <span className="ref-layer-label">
              {layer.icon}
              <span className="font-khmer">{layer.label}</span>
            </span>
            <span className={cn("ref-onoff", layer.on && "is-on")}>
              {layer.on ? "ON" : "OFF"}
            </span>
          </button>
        ))}
      </div>

      <div className="ref-export-fields">
        <label className="ref-field">
          <span>
            <Type size={14} aria-hidden="true" />
            <span className="font-khmer">អត្ថបទ</span>
          </span>
          <input
            value={design.credit}
            maxLength={120}
            placeholder="អត្ថបទសម្គាល់ / Watermark text"
            onChange={(event) => {
              const credit = event.target.value;
              onDesignChange({
                credit,
                showLogo: design.showLogo || Boolean(credit.trim()),
                creatorMode: design.logoData
                  ? credit.trim()
                    ? "logo_text"
                    : "logo"
                  : "text",
              });
            }}
          />
        </label>
        <label className="ref-field">
          <span>
            <span aria-hidden="true">Aa</span>
            <span className="font-khmer">ពុម្ពអក្សរ</span>
          </span>
          <span className="ref-font-row">
            <select
              value={design.creatorFont}
              onChange={(event) => onDesignChange({ creatorFont: event.target.value })}
              aria-label="ពុម្ពអក្សរសម្គាល់ (Watermark font)"
            >
              {KHMER_FONTS.map((font) => (
                <option key={font} value={font}>
                  {font}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="ref-icon-btn"
              onClick={onOpenCaptions}
              title="បើកការកំណត់អត្ថបទ និង Logo (Captions & Branding — no font-file upload in CamDub)"
              aria-label="បើកការកំណត់អត្ថបទ និង Logo"
            >
              <FolderOpen size={14} />
            </button>
            <button
              type="button"
              className="ref-icon-btn"
              onClick={() => onDesignChange({ creatorFont: "Noto Sans Khmer" })}
              title="កំណត់ពុម្ពអក្សរឡើងវិញ (Reset font)"
              aria-label="កំណត់ពុម្ពអក្សរឡើងវិញ"
            >
              <X size={14} />
            </button>
          </span>
        </label>
        <label className="ref-field">
          <span>
            <span aria-hidden="true">A</span>
            <span className="font-khmer">ទំហំអក្សរ</span>
          </span>
          <span className="ref-size-row">
            <input
              type="number"
              min={2}
              max={5}
              step={0.5}
              value={Math.round((design.creatorTextSize / 5.5) * 10) / 10}
              onChange={(event) => {
                const pct = Number(event.target.value);
                if (Number.isFinite(pct)) {
                  onDesignChange({
                    creatorTextSize: Math.min(24, Math.max(10, Math.round(pct * 5.5))),
                  });
                }
              }}
              aria-label="ទំហំអក្សរសម្គាល់ជាភាគរយ (Watermark font size percent)"
            />
            <span aria-hidden="true">%</span>
          </span>
        </label>
      </div>

      <p className="ref-export-hint font-khmer" title="Drag to move · corner resize is in Captions & Branding">
        អូសស្លាកលើវីដេអូដើម្បីផ្លាស់ទី · ទំហំអក្សរកំណត់ពី Font size
      </p>
      <button
        type="button"
        className="ref-btn ref-reset-layer"
        onClick={() =>
          onDesignChange({
            creatorX: 70,
            creatorY: 81,
            creatorBadgeWidth: 54,
            creatorBadgeHeight: 10,
            creatorTextSize: 22,
            creatorFont: "Noto Sans Khmer",
          })
        }
        title="កំណត់ស្រទាប់ឡើងវិញ (Reset layer)"
      >
        <RotateCcw size={14} aria-hidden="true" />
        <span className="font-khmer">កំណត់ស្រទាប់ឡើងវិញ</span>
      </button>

      <div className="ref-export-settings">
        <label>
          <span className="font-khmer">ទម្រង់</span>
          <select
            value={state.format}
            onChange={(event) =>
              onStateChange({ format: event.target.value as ReferenceExportState["format"] })
            }
          >
            <option value="mp4">MP4 + សំឡេងខ្មែរ</option>
            <option value="bundle">Bundle (ZIP)</option>
          </select>
        </label>
        <label>
          <span className="font-khmer">គុណភាព</span>
          <select
            value={state.quality}
            onChange={(event) => onStateChange({ quality: event.target.value })}
          >
            <option value="original">ដើម</option>
            <option value="720p">720p</option>
            <option value="1080p">1080p</option>
          </select>
        </label>
        <label>
          <span className="font-khmer">សំឡេងដើម {state.volume}%</span>
          <input
            type="range"
            min={0}
            max={50}
            step={1}
            value={state.volume}
            onChange={(event) => onStateChange({ volume: Number(event.target.value) })}
            aria-label="កម្រិតសំឡេងដើម (Original volume)"
          />
        </label>
        <label className="ref-check-row">
          <input
            type="checkbox"
            checked={state.autoFix}
            onChange={(event) => onStateChange({ autoFix: event.target.checked })}
          />
          <span className="font-khmer">AI កែស្វ័យប្រវត្តិមុននាំចេញ</span>
        </label>
        <label className="ref-check-row">
          <input
            type="checkbox"
            checked={state.exportAnyway}
            onChange={(event) => onStateChange({ exportAnyway: event.target.checked })}
          />
          <span className="font-khmer">នាំចេញទោះបីជាមានសញ្ញាព្រមាន</span>
        </label>
        <label className="ref-check-row">
          <input
            type="checkbox"
            checked={state.chinese}
            onChange={(event) => onStateChange({ chinese: event.target.checked })}
          />
          <span className="font-khmer">រួមអត្ថបទចិន</span>
        </label>
        <label className="ref-check-row">
          <input
            type="checkbox"
            checked={state.includeSource}
            onChange={(event) => onStateChange({ includeSource: event.target.checked })}
          />
          <span className="font-khmer">រួមវីដេអូដើមក្នុង Bundle</span>
        </label>
      </div>

      {copyrightCheck?.risk_level === "high" && (
        <label className="ref-copyright-ack">
          <ShieldCheck size={16} aria-hidden="true" />
          <span className="font-khmer">
            ហានិភ័យរក្សាសិទ្ធិខ្ពស់។ ខ្ញុំយល់ ហើយចង់បន្តនាំចេញ។
          </span>
          <input
            type="checkbox"
            checked={copyrightAcknowledged}
            onChange={(event) => onCopyrightAcknowledged(event.target.checked)}
          />
        </label>
      )}

      <div className="ref-export-log" aria-label="កំណត់ហេតុនាំចេញ (Export log)">
        {exportLog.length ? (
          exportLog.map((line, index) => <div key={`${index}-${line}`}>{line}</div>)
        ) : (
          <span className="font-khmer">កំណត់ហេតុនាំចេញ</span>
        )}
      </div>

      <div className="ref-export-actions">
        <button
          type="button"
          className="ref-btn ref-btn-primary ref-export-main"
          onClick={onExport}
          disabled={exporting}
          title="នាំចេញ (Export)"
        >
          {exporting ? (
            <Loader2 size={16} className="animate-spin" aria-hidden="true" />
          ) : (
            <Play size={16} aria-hidden="true" />
          )}
          <span className="font-khmer">នាំចេញ</span>
        </button>
        <button
          type="button"
          className="ref-btn"
          onClick={onStopExport}
          disabled={!exporting}
          title="បញ្ឈប់ការរង់ចាំនាំចេញ (Stop waiting — backend job continues)"
        >
          <span className="font-khmer">បញ្ឈប់</span>
        </button>
      </div>
      <div className="ref-export-status font-khmer" role="status">
        {exportStatus}
      </div>
    </div>
  );
}

export function ReferenceTimelineToolbar({
  fileLabel,
  follow,
  onFollow,
  onRefresh,
  qaPct,
  issuesOnly,
  onToggleIssues,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onPrev,
  onNext,
  onNextGap,
  snap,
  onSnap,
  syncPreview,
  onSyncPreview,
  onEdit,
  onRegenerate,
  regenerateDisabled,
  onTtsExport,
  ttsExportDisabled,
  frameRatio,
  onFrameRatio,
  zoom,
  onZoomChange,
  onFit,
  timeLabel,
  statusLine,
}: {
  fileLabel: string;
  follow: boolean;
  onFollow: (value: boolean) => void;
  onRefresh: () => void;
  qaPct: number;
  issuesOnly: boolean;
  onToggleIssues: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onPrev: () => void;
  onNext: () => void;
  onNextGap: () => void;
  snap: boolean;
  onSnap: (value: boolean) => void;
  syncPreview: boolean;
  onSyncPreview: (value: boolean) => void;
  onEdit: () => void;
  onRegenerate: () => void;
  regenerateDisabled?: boolean;
  onTtsExport: () => void;
  ttsExportDisabled?: boolean;
  frameRatio: EditorDesign["frameRatio"];
  onFrameRatio: (ratio: EditorDesign["frameRatio"]) => void;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  onFit: () => void;
  timeLabel: string;
  statusLine: string;
}) {
  const unavailable = "មិនទាន់មាន API ក្នុង CamDub (No CamDub API for this action yet)";
  return (
    <div className="ref-timeline-chrome">
      <div className="ref-timeline-toolbar" role="toolbar" aria-label="Timeline">
        <strong>Timeline</strong>
        <span className="ref-timeline-file" title={fileLabel}>
          {fileLabel}
        </span>
        <button
          type="button"
          className={cn("ref-tool-btn", follow && "is-active")}
          aria-pressed={follow}
          onClick={() => onFollow(!follow)}
          title="តាមដានប្រយោគដែលបានជ្រើស (Follow selected line)"
        >
          <span className="font-khmer">តាមដាន</span>
        </button>
        <button type="button" className="ref-tool-btn" onClick={onRefresh} title="ផ្ទុកឡើងវិញ (Refresh)">
          <RefreshCw size={14} aria-hidden="true" />
          <span className="font-khmer">ផ្ទុកឡើងវិញ</span>
        </button>
        <button
          type="button"
          className={cn("ref-tool-btn ref-qa-chip", issuesOnly && "is-active")}
          aria-pressed={issuesOnly}
          onClick={onToggleIssues}
          title="គុណភាពពីបន្ទាត់ដែលគ្មានសញ្ញា (QA from unflagged lines; click to filter flagged lines)"
        >
          <Check size={14} aria-hidden="true" />
          QA {qaPct.toFixed(1)}%
        </button>
        <button type="button" className="ref-tool-btn" disabled={!canUndo} onClick={onUndo} title="ត្រឡប់ក្រោយអត្ថបទ (Undo text edit)">
          <Undo2 size={14} aria-hidden="true" />
          Undo
        </button>
        <button type="button" className="ref-tool-btn" disabled={!canRedo} onClick={onRedo} title="ធ្វើម្តងទៀតអត្ថបទ (Redo text edit)">
          <Redo2 size={14} aria-hidden="true" />
          Redo
        </button>
        <button type="button" className="ref-tool-btn" disabled title={`Set start — ${unavailable}`}>
          <span className="font-khmer">កំណត់ចាប់ផ្តើម</span>
        </button>
        <button type="button" className="ref-tool-btn" disabled title={`Set end — ${unavailable}`}>
          <span className="font-khmer">កំណត់បញ្ចប់</span>
        </button>
        <button type="button" className="ref-tool-btn" disabled title={`Split — ${unavailable}`}>
          <Scissors size={14} aria-hidden="true" />
          <span className="font-khmer">បំបែក</span>
        </button>
        <button type="button" className="ref-tool-btn" disabled title={`Merge — ${unavailable}`}>
          <Split size={14} aria-hidden="true" />
          <span className="font-khmer">បញ្ចូល</span>
        </button>
        <button type="button" className="ref-tool-btn ref-tool-icon" onClick={onPrev} title="ប្រយោគមុន (Previous line)" aria-label="ប្រយោគមុន">
          <ChevronLeft size={15} />
        </button>
        <button type="button" className="ref-tool-btn ref-tool-icon" onClick={onNext} title="ប្រយោគបន្ទាប់ (Next line)" aria-label="ប្រយោគបន្ទាប់">
          <ChevronRight size={15} />
        </button>
        <button type="button" className="ref-tool-btn ref-next-gap" onClick={onNextGap} title="ទៅបញ្ហាបន្ទាប់ (Next gap — flagged or missing voice)">
          <AlertTriangle size={14} aria-hidden="true" />
          <span className="font-khmer">បញ្ហាបន្ទាប់</span>
        </button>
        <button
          type="button"
          className={cn("ref-tool-btn", snap && "is-active")}
          aria-pressed={snap}
          onClick={() => onSnap(!snap)}
          title="ទាញជាប់ព្រំដែនប្រយោគ (Snap scrubbing to line boundaries)"
        >
          <Magnet size={14} aria-hidden="true" />
          Snap
        </button>
        <button
          type="button"
          className={cn("ref-tool-btn", syncPreview && "is-active")}
          aria-pressed={syncPreview}
          onClick={() => onSyncPreview(!syncPreview)}
          title="ធ្វើសមកាលកម្មការមើលជាមុន (Sync preview when selecting a line)"
        >
          <Gauge size={14} aria-hidden="true" />
          <span className="font-khmer">សមកាលកម្ម</span>
        </button>
      </div>

      <div className="ref-timeline-toolbar ref-timeline-toolbar-second" role="toolbar" aria-label="Timeline actions">
        <span className="ref-timeline-time tabular-nums">{timeLabel}</span>
        <span className="ref-toolbar-spacer" />
        <button type="button" className="ref-tool-btn" disabled title={`+ Subtitle — ${unavailable}`}>
          <Plus size={14} aria-hidden="true" />
          <span className="font-khmer">បន្ថែមអត្ថបទ</span>
        </button>
        <button type="button" className="ref-tool-btn" onClick={onEdit} title="កែប្រយោគក្នុង Inspector (Edit in Inspector)">
          <span className="font-khmer">កែ</span>
        </button>
        <button type="button" className="ref-tool-btn" disabled title={`Delete — ${unavailable}`}>
          <Trash2 size={14} aria-hidden="true" />
          <span className="font-khmer">លុប</span>
        </button>
        <button
          type="button"
          className="ref-tool-btn"
          disabled={regenerateDisabled}
          onClick={onRegenerate}
          title="បង្កើតសំឡេងឡើងវិញសម្រាប់ប្រយោគដែលបានជ្រើស (Regenerate TTS)"
        >
          <RefreshCw size={14} aria-hidden="true" />
          <span className="font-khmer">បង្កើតសំឡេងឡើងវិញ</span>
        </button>
        <button
          type="button"
          className="ref-tool-btn ref-tool-primary"
          disabled={ttsExportDisabled}
          onClick={onTtsExport}
          title="បង្កើតសំឡេងដែលខ្វះ រួចនាំចេញ (TTS + Export)"
        >
          <span className="font-khmer">សំឡេង + នាំចេញ</span>
        </button>
        <label className="ref-video-select" title="ស៊ុមវីដេអូ (Video frame ratio)">
          <Film size={14} aria-hidden="true" />
          <select
            value={frameRatio}
            onChange={(event) =>
              onFrameRatio(event.target.value as EditorDesign["frameRatio"])
            }
            aria-label="ស៊ុមវីដេអូ (Video frame ratio)"
          >
            <option value="source">Video · ដើម</option>
            <option value="16:9">Video · 16:9</option>
            <option value="9:16">Video · 9:16</option>
            <option value="1:1">Video · 1:1</option>
            <option value="4:5">Video · 4:5</option>
          </select>
        </label>
        <button
          type="button"
          className="ref-tool-btn ref-tool-icon"
          onClick={() => onZoomChange(zoom - 0.25)}
          disabled={zoom <= 0.5}
          title="បង្រួម Timeline (Zoom out)"
          aria-label="បង្រួម Timeline"
        >
          −
        </button>
        <span className="ref-zoom-value tabular-nums">{zoom.toFixed(2)}×</span>
        <button
          type="button"
          className="ref-tool-btn ref-tool-icon"
          onClick={() => onZoomChange(zoom + 0.25)}
          disabled={zoom >= 4}
          title="ពង្រីក Timeline (Zoom in)"
          aria-label="ពង្រីក Timeline"
        >
          +
        </button>
        <button type="button" className="ref-tool-btn" onClick={onFit} title="បង្ហាញទាំងមូល (Fit timeline)">
          Fit
        </button>
      </div>
      <div className="ref-timeline-status font-khmer" role="status">
        {statusLine}
      </div>
    </div>
  );
}
