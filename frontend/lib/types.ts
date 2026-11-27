export type ProjectStatus =
  | "queued"
  | "processing"
  | "paused"
  | "ready"
  | "failed"
  | "cancelled"
  | "exported";

export type StageStatus = "pending" | "running" | "done" | "error" | "paused";

export interface StageState {
  key: string;
  label: string;
  label_en: string;
  status: StageStatus;
  pct: number;
  items_done?: number;
  items_total?: number | null;
  items_per_second?: number | null;
  eta_seconds?: number | null;
  substage?: string;
  device?: string | null;
}

export interface Project {
  id: string;
  title: string;
  story_title?: string | null;
  story_title_status?: "pending" | "generating" | "ready" | "failed" | "unavailable";
  story_title_error?: string | null;
  source_type: "upload" | "url" | "demo";
  source_url: string | null;
  source_path: string | null;
  thumbnail: string | null;
  thumbnail_url: string | null;
  language: string;
  style: string;
  status: ProjectStatus;
  progress: number;
  current_stage: string | null;
  stage_states: StageState[];
  duration: number;
  error: string | null;
  export_path: string | null;
  video_url?: string | null;
  background_audio_url?: string | null;
  waveform?: number[];
  coverage?: number;
  speech_duration?: number;
  rights_confirmed?: number;
  source_meta?: SourceMeta | null;
  hard_subtitles?: number;
  subtitle_region?: string | null;
  detected_language?: string | null;
  language_confirmed?: number;
  test_seconds?: number;
  test_done?: number;
  speed_preset?: "fast" | "balanced" | "quality";
  created_at: string;
  updated_at: string;
}

export interface StageTiming {
  stage: string;
  started_at: number;
  ended_at: number;
  duration_seconds: number;
  items_done: number | null;
  items_per_second: number | null;
}

export interface SourceMeta {
  title: string;
  original_title?: string;
  clean_title?: string;
  duration: number | null;
  thumbnail: string | null;
  uploader: string | null;
  webpage_url: string;
  extractor: string | null;
  size_mb: number | null;
  warnings: string[];
  rights_required: boolean;
}

export interface StorageDrive {
  id: string;
  label: string;
  path: string;
  free_gb: number;
  total_gb: number;
  available: boolean;
}

export interface SegmentFlag {
  id: number;
  segment_id: number;
  project_id: string;
  kind: string;
  reason: string;
  created_at: string;
}

export interface Chunk {
  project_id: string;
  idx: number;
  start: number;
  end: number;
  status: string;
  stt_status: string;
  error: string | null;
}

export interface JobState {
  project_id: string;
  stage: string;
  chunk_idx: number;
  status: string;
  error: string | null;
  updated_at: string;
  retry_at?: number | null;
}

export interface Speaker {
  id: string;
  project_id: string;
  label: string;
  gender: string;
  age_group: string;
  preset: string;
  voice: string;
  color: string;
  sample_path: string | null;
  sample_url: string | null;
  order_idx: number;
}

export interface Segment {
  id: number;
  project_id: string;
  idx: number;
  start: number;
  end: number;
  text_zh: string;
  text_km_draft: string;
  text_km_final: string;
  speaker_id: string | null;
  locked: boolean;
  refined: boolean;
  tts_path: string | null;
  tts_duration?: number | null;
  tts_status: string;
  audio_url: string | null;
  non_dialogue?: boolean;
  dialogue_reason?: string | null;
  created_at: string;
}

export interface GlossaryEntry {
  term: string;
  translation: string;
}

export interface ProjectPayload {
  project: Project;
  segments: Segment[];
  speakers: Speaker[];
  glossary: GlossaryEntry[];
  segment_count: number;
  flags?: SegmentFlag[];
  chunks?: Chunk[];
  job_state?: JobState | null;
}

export interface Voice {
  id: string;
  name: string;
  gender: string;
  tone: string;
}

export interface Preset {
  id: string;
  label: string;
  label_en: string;
  rate?: string;
  pitch?: string;
}

export interface Option {
  id: string;
  label: string;
  label_en?: string;
  short?: string;
}

export interface RefineMode {
  id: string;
  label: string;
  label_en: string;
  desc: string;
}

export interface Meta {
  languages: Option[];
  styles: Option[];
  presets: Preset[];
  voices: Voice[];
  refine_modes: RefineMode[];
  stages: { key: string; label: string; label_en: string; weight: number }[];
}

export interface HealthCheck {
  ok?: boolean;
  label?: string;
  provider?: string;
  live?: boolean;
  error?: string;
  detail?: string;
  version?: string;
  fix_km?: string;
  fix_cmd?: string;
  key?: string;
  libass?: boolean | null;
  harfbuzz?: boolean | null;
  free_gb?: number;
}

export interface Health {
  status: string;
  version: string;
  ffmpeg: boolean;
  ffprobe: boolean;
  ytdlp: boolean;
  faster_whisper: boolean;
  edge_tts: boolean;
  llm_provider: string;
  llm_live: boolean;
  tts_provider: string;
  demo_enabled: boolean;
  checks: Record<string, HealthCheck>;
  required_failures?: HealthCheck[];
  start_blockers?: HealthCheck[];
  llm_blocker?: HealthCheck | null;
  can_start?: boolean;
  stage_requirements?: Record<string, string[]>;
  devices?: { stt: string; separate: string };
  disk_free_gb?: number;
}

export interface Settings {
  llm_provider: string;
  llm_model: string;
  gemini_api_key: string;
  claude_api_key: string;
  ollama_url: string;
  tts_provider: string;
  tts_voice_male: string;
  tts_voice_female: string;
  auto_refine: boolean;
  stt_model: string;
  stt_device: string;
  stt_compute: string;
  demucs_device: string;
  require_coverage: boolean;
  llm_rpm?: number;
  llm_burst?: number;
  llm_retries?: number;
  llm_cache?: boolean;
  temp_dir?: string;
  delete_after_download?: boolean;
  retention_hours?: number;
  max_source_mb?: number;
  gemini_api_key_set?: boolean;
  claude_api_key_set?: boolean;
}

export interface ConnectionTest {
  ok: boolean;
  provider: string;
  model: string;
  latency_ms: number;
  error_kind: string | null;
  message_km: string;
  reply_preview?: string;
}

export interface Estimate {
  duration: number;
  speech_seconds: number;
  hardware: {
    cpu_cores: number;
    ram_gb: number;
    gpu: {
      name: string | null;
      vram_gb: number;
      cuda: boolean;
      runtime_error?: string;
    };
  };
  stt: { model: string; download_mb: number };
  disk_need_gb: number;
  stages_seconds: Record<string, number>;
  total_seconds: number;
  llm_calls: number;
  llm_live: boolean;
  recommended: { model: string; device: string; compute: string };
  llm_provider?: string;
  llm_model?: string;
  test_seconds?: number;
  label_km?: string;
}

export interface LanguageResult {
  lang: string;
  confidence: number;
  mixed: boolean;
  shares: Record<string, number>;
  note_km?: string;
}

export interface ExportFile {
  name: string;
  filename: string;
  url: string;
  size: number;
  kind: string;
}

export interface StorageInfo {
  temp_dir: string;
  exists: boolean;
  writable: boolean;
  used_bytes: number;
  free_bytes: number;
  total_bytes: number;
  needed_bytes: number | null;
  can_start: boolean;
  warning: boolean;
  retention_hours: number;
  delete_after_download: boolean;
}

export interface StorageFolderItem {
  name: string;
  path: string;
  free_bytes?: number | null;
}

export interface StorageBrowseResult {
  current: string | null;
  parent: string | null;
  folders: StorageFolderItem[];
  free_bytes: number | null;
}

export interface ExportResult {
  ok: boolean;
  files: ExportFile[];
  warning: string | null;
  video_rendered: boolean;
  coverage: number;
  flags: SegmentFlag[];
  zip_url: string | null;
}
