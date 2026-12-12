import type { EditorCounts } from "./editorCounts";
import type {
  Health,
  JobState,
  Project,
  Settings,
  StageState,
} from "./types";

export type ReferenceStageKey = "transcribe" | "translate" | "tts" | "export";
export type ReferenceStageStatus =
  | "done"
  | "working"
  | "waiting"
  | "paused"
  | "failed"
  | "stopped";

export interface ReferenceStage {
  key: ReferenceStageKey;
  labelKm: string;
  labelEn: string;
  status: ReferenceStageStatus;
  done: number;
  total: number;
  pct: number;
  detail: string;
}

export interface ReferenceWorker {
  id: string;
  badge: "ASR" | "LLM" | "TTS" | "EXP";
  name: string;
  status: "DONE" | "WORKING" | "STOPPED" | "WAITING" | "FAILED";
  current: string;
  action: "settings" | "refresh" | "processing";
}

export interface PipelineSnapshot {
  overallPct: number;
  stages: ReferenceStage[];
  workers: ReferenceWorker[];
  working: number;
  workerTotal: number;
  queue: number;
  mediaDone: number;
  mediaTotal: number;
  rate: string;
  eta: string;
  review: number;
  errors: number;
  qaPct: number;
  connections: { media: string; asr: string; llm: string; tts: string; gpu: string };
  activeConnections: number;
  statusText: string;
}

const clampPct = (value: number) =>
  Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));

function stageByKey(project: Project | undefined, keys: string[]): StageState[] {
  const states = project?.stage_states || [];
  return keys
    .map((key) => states.find((stage) => stage.key === key))
    .filter((stage): stage is StageState => Boolean(stage));
}

function groupStatus(stages: StageState[], project?: Project): ReferenceStageStatus {
  if (stages.some((stage) => stage.status === "error")) return "failed";
  if (stages.some((stage) => stage.status === "running")) return "working";
  if (stages.some((stage) => stage.status === "paused") || project?.status === "paused")
    return "paused";
  if (stages.length && stages.every((stage) => stage.status === "done")) return "done";
  if (project?.status === "cancelled") return "stopped";
  return "waiting";
}

function groupPct(stages: StageState[], fallback: number): number {
  if (!stages.length) return clampPct(fallback);
  if (stages.every((stage) => stage.status === "done")) return 100;
  return clampPct(
    stages.reduce(
      (sum, stage) => sum + (stage.status === "done" ? 100 : stage.pct || 0),
      0,
    ) / stages.length,
  );
}

function formatEta(seconds?: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "—";
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)}m`;
  return `${(seconds / 3600).toFixed(1)}h`;
}

/**
 * One derived pipeline snapshot for the reference-layout editor.
 *
 * Line counts always come from selectEditorCounts (the existing single
 * source of truth). Stage state comes from project.stage_states/job_state;
 * engine availability comes from /api/health and provider names from
 * /api/settings. Nothing here invents a worker or a queue: CamDub has one
 * sequential pipeline, so the five rows are its real engine roles.
 */
export function selectPipelineSnapshot(input: {
  project?: Project;
  jobState?: JobState | null;
  counts: EditorCounts;
  health?: Health | null;
  settings?: Settings | null;
  bulkGenerating?: boolean;
  exporting?: boolean;
}): PipelineSnapshot {
  const { project, jobState, counts, health, settings } = input;
  const total = Math.max(0, counts.total);
  const translatedDone = Math.max(0, total - counts.flagged);
  const qaPct = total > 0 ? clampPct((translatedDone / total) * 100) : 100;

  const transcribeStages = stageByKey(project, ["ingest", "separate", "stt", "diarize"]);
  const translateStages = stageByKey(project, ["translate", "refine", "verify"]);
  const ttsStages = stageByKey(project, ["tts", "style", "timing"]);
  const exportStages = stageByKey(project, ["render"]);

  const transcribeStatus = groupStatus(transcribeStages, project);
  const translateStatus = groupStatus(translateStages, project);
  let ttsStatus = groupStatus(ttsStages, project);
  if (input.bulkGenerating) ttsStatus = "working";
  else if (counts.missing > 0 && ttsStatus === "done") ttsStatus = "waiting";

  const exported = Boolean(project?.export_path) || project?.status === "exported";
  let exportStatus: ReferenceStageStatus = exported
    ? "done"
    : groupStatus(exportStages, project);
  if (input.exporting) exportStatus = "working";
  else if (!exported && exportStatus === "done") exportStatus = "waiting";

  const stages: ReferenceStage[] = [
    {
      key: "transcribe",
      labelKm: "ស្តាប់សំឡេង",
      labelEn: "Transcribe",
      status: transcribeStatus,
      done: transcribeStatus === "done" ? total : 0,
      total,
      pct: groupPct(transcribeStages, transcribeStatus === "done" ? 100 : 0),
      detail: settings?.stt_model || "faster-whisper",
    },
    {
      key: "translate",
      labelKm: "បកប្រែ",
      labelEn: "Translate",
      status: translateStatus,
      done: translatedDone,
      total,
      pct: total > 0 ? qaPct : groupPct(translateStages, 0),
      detail: settings?.llm_model || health?.llm_provider || "Gemini",
    },
    {
      key: "tts",
      labelKm: "បង្កើតសំឡេង",
      labelEn: "TTS",
      status: ttsStatus,
      done: counts.ready,
      total,
      pct: counts.dialogueTotal > 0 ? clampPct((counts.ready / counts.dialogueTotal) * 100) : 0,
      detail: settings?.tts_provider || health?.tts_provider || "Edge TTS",
    },
    {
      key: "export",
      labelKm: "នាំចេញ",
      labelEn: "Export",
      status: exportStatus,
      done: exported ? 1 : 0,
      total: 1,
      pct: exported ? 100 : input.exporting ? 50 : 0,
      detail: "FFmpeg",
    },
  ];

  const workerStatus = (
    stage: ReferenceStage,
    online: boolean,
  ): ReferenceWorker["status"] => {
    if (stage.status === "failed") return "FAILED";
    if (stage.status === "working") return "WORKING";
    if (stage.status === "done") return "DONE";
    if (!online || stage.status === "stopped" || stage.status === "paused")
      return "STOPPED";
    return "WAITING";
  };

  const fileLabel = project?.title || "គម្រោង";
  const workers: ReferenceWorker[] = [
    {
      id: "asr",
      badge: "ASR",
      name: `Transcribe · ${settings?.stt_model || "faster-whisper"}`,
      status: workerStatus(stages[0], Boolean(health?.faster_whisper)),
      current: fileLabel,
      action: "processing",
    },
    {
      id: "llm-translate",
      badge: "LLM",
      name: `Translate · ${settings?.llm_model || health?.llm_provider || "Gemini"}`,
      status: workerStatus(stages[1], Boolean(health?.llm_live)),
      current: `${counts.flagged} ប្រយោគត្រូវពិនិត្យ`,
      action: "settings",
    },
    {
      id: "llm-verify",
      badge: "LLM",
      name: `Verify/Refine · ${settings?.llm_provider || health?.llm_provider || "Gemini"}`,
      status:
        stages[1].status === "working"
          ? "WORKING"
          : health?.llm_live
            ? "WAITING"
            : "STOPPED",
      current: `QA ${qaPct.toFixed(1)}%`,
      action: "settings",
    },
    {
      id: "tts",
      badge: "TTS",
      name: `Voice · ${settings?.tts_provider || health?.tts_provider || "Edge TTS"}`,
      status: workerStatus(stages[2], Boolean(health?.edge_tts)),
      current: `${counts.ready}/${counts.dialogueTotal} ប្រយោគសន្ទនា`,
      action: "refresh",
    },
    {
      id: "export",
      badge: "EXP",
      name: "Export · FFmpeg",
      status: workerStatus(stages[3], Boolean(health?.ffmpeg)),
      current: exported ? "មានឯកសារលទ្ធផល" : "រង់ចាំនាំចេញ",
      action: "refresh",
    },
  ];

  const working = workers.filter((worker) => worker.status === "WORKING").length;
  const gpuOnline =
    jobState?.device === "cuda" ||
    health?.devices?.stt === "cuda" ||
    health?.devices?.separate === "cuda";
  const connections = {
    media: project ? "1/1" : "0/1",
    asr: health?.faster_whisper ? "1/1" : "0/1",
    llm: health?.llm_live ? "1/1" : "0/1",
    tts: health?.edge_tts ? "1/1" : "0/1",
    gpu: gpuOnline ? "1/1" : "0/1",
  };
  const activeConnections = Object.values(connections).filter((value) =>
    value.startsWith("1/"),
  ).length;

  const rateValue =
    jobState?.realtime_factor ??
    [...transcribeStages, ...translateStages, ...ttsStages].find(
      (stage) => stage.items_per_second != null,
    )?.items_per_second;
  const etaValue =
    jobState?.eta_seconds ??
    [...transcribeStages, ...translateStages, ...ttsStages].find(
      (stage) => stage.eta_seconds != null,
    )?.eta_seconds;

  return {
    overallPct: clampPct(
      stages.reduce((sum, stage) => sum + stage.pct, 0) / stages.length,
    ),
    stages,
    workers,
    working,
    workerTotal: workers.length,
    // Lines still waiting for voice are the only real queue the editor can
    // prove from its payload; there is no router-queue endpoint in api.ts.
    queue: counts.missing,
    mediaDone: exported ? 1 : 0,
    mediaTotal: 1,
    rate: rateValue == null ? "—" : `${Number(rateValue).toFixed(1)}×`,
    eta: formatEta(etaValue),
    review: counts.flagged,
    errors: counts.failed + (project?.error ? 1 : 0),
    qaPct,
    connections,
    activeConnections,
    statusText:
      project?.status === "processing"
        ? "កំពុងដំណើរការ"
        : project?.status === "paused"
          ? "បានផ្អាក"
          : exported
            ? "បាននាំចេញ"
            : counts.missing > 0
              ? "TTS មិនទាន់រួចរាល់"
              : "រួចរាល់",
  };
}
