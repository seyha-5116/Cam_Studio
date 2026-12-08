import type {
  ConnectionTest,
  CopyrightCheck,
  ProviderInfo,
  ProviderTestResult,
  ProvidersResponse,
  ResumeResult,
  RetryStageResult,
  Estimate,
  ExportResult,
  GlossaryEntry,
  Health,
  LanguageResult,
  Meta,
  Project,
  ProjectPayload,
  Segment,
  SegmentFlag,
  Settings,
  SourceMeta,
  Speaker,
  StorageDrive,
  StorageInfo,
  StorageBrowseResult,
  StageTiming,
} from "./types";

export const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL || "/backend-proxy"
).replace(/\/$/, "");

export class ApiError extends Error {
  status: number;
  details: unknown;
  constructor(message: string, status = 0, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

export type ExportOptions = {
  format: string;
  burn_subtitles: boolean;
  chinese_subtitles: boolean;
  quality: string;
  original_volume: number;
  include_source: boolean;
  override_coverage?: boolean;
  auto_fix?: boolean;
  subtitle_placement?: string;
  cover_original?: boolean;
  cover_mode?: string;
  subtitle_region?: number[] | null;
  caption_font?: string;
  caption_size?: number;
  caption_color?: string;
  logo_data?: string;
  creator_credit?: string;
  creator_position?: "top" | "bottom";
  creator_animation?: "aurora" | "cyber" | "fire" | "gold" | "rose" | "ocean" | "violet" | "lime" | "rainbow" | "ice" | "prism";
  creator_background?: string;
  creator_background_style?: "glass" | "none" | "black" | "white" | "custom" | "gradient";
  creator_text_color?: string;
  creator_opacity?: number;
  creator_text_size?: number;
  creator_text_align?: "left" | "center" | "right";
  creator_font?: string;
  creator_letter_spacing?: number;
  creator_outline?: boolean;
  creator_outline_color?: string;
  creator_mode?: "text" | "logo" | "logo_text";
  creator_logo_size?: number;
  creator_logo_shape?: "original" | "circle" | "rounded";
  creator_logo_position?: "left" | "right" | "top";
  creator_badge_width?: number;
  creator_badge_height?: number;
  creator_x?: number;
  creator_y?: number;
  creator_border_enabled?: boolean;
  creator_border_style?: "none" | "solid" | "dashed" | "double" | "gradient";
  creator_border_color?: string;
  creator_border_width?: number;
  creator_animation_speed?: number;
  creator_direction?: "cw" | "ccw";
  creator_tail_length?: number;
  creator_glow?: number;
  creator_safe_zone?: boolean;
  creator_timing_mode?: "whole" | "range";
  creator_start?: number;
  creator_end?: number | null;
  frame_ratio?: "source" | "16:9" | "9:16" | "1:1" | "4:5";
  video_fit?: "contain" | "cover";
  video_zoom?: number;
};

export function assetUrl(path: string | null | undefined): string {
  if (!path) return "";
  if (/^https?:\/\//i.test(path) || path.startsWith("blob:") || path.startsWith("data:")) {
    return path;
  }
  return `${API_BASE}${path.startsWith("/") ? "" : "/"}${path}`;
}

async function request<T>(path: string, init?: RequestInit, timeoutMs = 60000): Promise<T> {
  let res: Response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = { ...(init?.headers as Record<string, string> | undefined) };
    if (init?.body && !(init.body instanceof FormData) && !headers["Content-Type"] && !headers["content-type"]) {
      headers["Content-Type"] = "application/json";
    }
    res = await fetch(`${API_BASE}${path}`, {
      cache: "no-store",
      ...init,
      headers,
      signal: init?.signal ?? controller.signal,
    });
  } catch (e) {
    if ((e as Error)?.name === "AbortError") {
      throw new ApiError(
        "ការភ្ជាប់ទៅ backend យូរពេក (timeout)។ សូមពិនិត្យថា API កំពុងដំណើរការនៅ port 8000 រួចព្យាយាមម្តងទៀត។"
      );
    }
    throw new ApiError(
      "មិនអាចភ្ជាប់ទៅ backend បានទេ។ សូមពិនិត្យថា API កំពុងដំណើរការនៅ port 8000។"
    );
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let message = `មានបញ្ហា (${res.status})`;
    let details: unknown;
    // Clone before parsing: if the body is not JSON, res.json() consumes it
    // and a second read would fail. The clone lets us fall back to raw text.
    const textClone = res.clone();
    try {
      const data = await res.json();
      // Keep the whole parsed body so callers reading err.details.detail work.
      details = data;
      if (typeof data?.detail === "string") message = data.detail;
      else if (data?.detail?.message) message = data.detail.message;
      else if (Array.isArray(data?.detail)) message = data.detail[0]?.msg || message;
      else if (data?.detail != null) {
        const raw = JSON.stringify(data.detail);
        message = `${message} — ${raw.slice(0, 200)}`;
      }
    } catch {
      // Not JSON (proxy 500/502 HTML page, crashed backend, empty body):
      // surface the readable text instead of a bare "(500)".
      try {
        const raw = (await textClone.text())
          .replace(/<[^>]*>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        if (raw) message = `មានបញ្ហា (${res.status}) — ${raw.slice(0, 200)}`;
      } catch {
        /* ignore — keep the bare status message */
      }
    }
    throw new ApiError(message, res.status, details);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  health: (storageDrive?: string) =>
    request<Health>(`/api/health${storageDrive ? `?storage_drive=${encodeURIComponent(storageDrive)}` : ""}`, undefined, 10000),
  storageDrives: () => request<{ drives: StorageDrive[]; recommended: string | null; minimum_free_gb: number }>("/api/storage/drives"),
  storage: (sourceSizeMb?: number | null, duration?: number | null) => {
    const params = new URLSearchParams();
    if (sourceSizeMb) params.set("source_size_mb", String(sourceSizeMb));
    if (duration) params.set("duration", String(duration));
    const query = params.toString();
    return request<StorageInfo>(`/api/storage${query ? `?${query}` : ""}`);
  },
  browseStorage: (path?: string) => request<StorageBrowseResult>(`/api/storage/browse${path ? `?path=${encodeURIComponent(path)}` : ""}`),
  createStorageFolder: (parent: string, name = "CamDubTemp") => request<{ path: string; used_fallback: boolean; message: string }>("/api/storage/create-folder", {
    method: "POST", body: JSON.stringify({ parent, name }),
  }),
  cleanupStorage: () => request<{ ok: boolean; cleaned: number; bytes_removed: number; skipped_running: number }>("/api/cleanup", { method: "POST" }),
  cleanupProject: (id: string) => request<{ ok: boolean; bytes_removed: number; text_preserved: boolean }>(`/api/projects/${id}/cleanup`, { method: "POST" }),
  meta: () => request<Meta>("/api/meta"),

  listProjects: () => request<{ projects: Project[] }>("/api/projects"),
  getProject: (id: string) => request<ProjectPayload>(`/api/projects/${id}`, undefined, 15000),
  generateStoryTitle: (id: string) =>
    request<{
      ok: boolean;
      story_title: string | null;
      story_title_status: Project["story_title_status"];
      story_title_error: string | null;
    }>(`/api/projects/${id}/story-title/generate`, { method: "POST" }),
  projectTimings: (id: string) => request<{ timings: StageTiming[] }>(`/api/projects/${id}/timings`),
  createProject: (form: FormData) =>
    request<ProjectPayload>("/api/projects", { method: "POST", body: form }),
  deleteProject: (id: string) =>
    request<{ ok: boolean }>(`/api/projects/${id}`, { method: "DELETE" }),
  startProject: (id: string, testSeconds?: number, speedPreset: "fast" | "balanced" | "quality" = "balanced") =>
    request<{ ok: boolean; status: string; llm_pending?: boolean; llm_blocker?: { detail?: string } | null; test_seconds?: number; speed_preset?: string }>(
      `/api/projects/${id}/start`,
      {
        method: "POST",
        body: JSON.stringify({ test_seconds: testSeconds || null, speed_preset: speedPreset }),
      }
    ),
  resumeProject: (id: string) =>
    request<ResumeResult>(`/api/projects/${id}/resume`, { method: "POST" }),
  // P6: retry one failed stage only — the rest of the job is untouched.
  retryStage: (id: string, stage: string) =>
    request<RetryStageResult>(`/api/projects/${id}/retry-stage`, {
      method: "POST",
      body: JSON.stringify({ stage }),
    }),
  // P10: GET /api/projects/{id}/logs — plain-text download. request<T>
  // expects JSON, so this uses fetch directly with the same friendly
  // error wording (never a bare "(500)").
  downloadProjectLogs: async (id: string): Promise<Blob> => {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}/api/projects/${id}/logs`, { cache: "no-store" });
    } catch {
      throw new ApiError(
        "មិនអាចភ្ជាប់ទៅ backend បានទេ។ សូមពិនិត្យថា API កំពុងដំណើរការនៅ port 8000។"
      );
    }
    if (!res.ok) {
      throw new ApiError(`មិនអាចទាញយក log បានទេ (${res.status})។ សូមព្យាយាមម្តងទៀត។`, res.status);
    }
    return res.blob();
  },
  // P9: AI provider list / save / per-provider test.
  getProviders: () =>
    request<ProvidersResponse>("/api/settings/providers", undefined, 15000),
  saveProviders: (body: { priority?: string[]; active_provider?: string }) =>
    request<ProvidersResponse>("/api/settings/providers", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  testProvider: (provider: string) =>
    request<ProviderTestResult>("/api/settings/providers/test", {
      method: "POST",
      body: JSON.stringify({ provider }),
    }, 600000),

  continueProject: (id: string) =>
    request<{ ok: boolean; status: string }>(`/api/projects/${id}/continue`, { method: "POST" }),
  genericEstimate: (duration: number, sttModel?: string) =>
    request<Estimate>(
      `/api/estimate?duration=${encodeURIComponent(duration)}${
        sttModel ? `&stt_model=${encodeURIComponent(sttModel)}` : ""
      }`
    ),
  estimate: (id: string, sttModel?: string) =>
    request<Estimate>(
      `/api/projects/${id}/estimate${sttModel ? `?stt_model=${encodeURIComponent(sttModel)}` : ""}`
    ),
  detectLanguage: (id: string) =>
    request<{ ok: boolean; result: LanguageResult }>(`/api/projects/${id}/detect-language`, {
      method: "POST",
    }),
  confirmLanguage: (id: string, language: string) =>
    request<{ ok: boolean; status: string }>(`/api/projects/${id}/confirm-language`, {
      method: "POST",
      body: JSON.stringify({ language }),
    }),
  cancelProject: (id: string) =>
    request<{ ok: boolean; status: string }>(`/api/projects/${id}/cancel`, { method: "POST" }),
  eventsUrl: (id: string) => `${API_BASE}/api/projects/${id}/events`,
  previewUrl: (url: string) =>
    request<{ ok: boolean; meta: SourceMeta }>("/api/ingest/preview", {
      method: "POST",
      body: JSON.stringify({ url }),
    }),
  coverage: (id: string) =>
    request<{ coverage: number; missing: number; total: number; translation_issues: number; flags: SegmentFlag[]; blocking: boolean }>(
      `/api/projects/${id}/coverage`
    ),
  // Phase 1 — Copyright Risk Check: read-only, no data is changed.
  copyrightCheck: (id: string) =>
    request<CopyrightCheck>(`/api/projects/${id}/copyright-check`, undefined, 15000),
  verify: (id: string, overrideCoverage = false) =>
    request<{ ok: boolean; coverage: number; flags: SegmentFlag[]; total: number }>(
      `/api/projects/${id}/verify`,
      { method: "POST", body: JSON.stringify({ override_coverage: overrideCoverage }) }
    ),
  repairTranslationIssues: (id: string) =>
    request<{
      ok: boolean;
      reviewed: number;
      changed: number;
      locked: number;
      remaining: number;
      reprocess_started: boolean;
      coverage: number;
    }>(`/api/projects/${id}/repair-translation-issues`, { method: "POST" }),

  segments: (id: string) =>
    request<{ segments: Segment[] }>(`/api/projects/${id}/segments`),
  patchSegment: (
    id: number,
    body: Partial<Pick<Segment, "text_km_final" | "text_zh" | "speaker_id" | "locked">>
  ) => request<Segment>(`/api/segments/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  refineSegment: (id: number, mode: string) =>
    request<Segment>(`/api/segments/${id}/refine`, {
      method: "POST",
      body: JSON.stringify({ mode }),
    }),
  refineAll: (projectId: string, mode: string) =>
    request<{ ok: boolean; updated: number; segments: Segment[] }>(
      `/api/projects/${projectId}/refine`,
      { method: "POST", body: JSON.stringify({ mode }) }
    ),
  segmentTts: (id: number, body?: { voice?: string; preset?: string }) =>
    request<Segment>(`/api/segments/${id}/tts`, {
      method: "POST",
      body: JSON.stringify(body || {}),
    }),

  patchSpeaker: (id: string, body: Partial<Speaker>) =>
    request<Speaker>(`/api/speakers/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  previewSpeaker: (id: string, body?: { voice?: string; preset?: string }) =>
    request<{ url: string; provider: string; voice: string; preset: string; text: string }>(
      `/api/speakers/${id}/preview`,
      { method: "POST", body: JSON.stringify(body || {}) }
    ),

  glossary: (projectId: string) =>
    request<{ entries: GlossaryEntry[] }>(`/api/projects/${projectId}/glossary`),
  saveGlossary: (projectId: string, entries: GlossaryEntry[]) =>
    request<{ entries: GlossaryEntry[] }>(`/api/projects/${projectId}/glossary`, {
      method: "PUT",
      body: JSON.stringify({ entries }),
    }),

  exportProject: (
    projectId: string,
    body: ExportOptions
  ) =>
    request<ExportResult>(`/api/projects/${projectId}/export`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  startExport: (
    projectId: string,
    body: ExportOptions
  ) =>
    request<{ job_id: string; status: string }>(`/api/projects/${projectId}/export/start`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  exportJob: (projectId: string, jobId: string) =>
    request<{
      job_id: string;
      status: "queued" | "running" | "done" | "failed";
      phase: string | null;
      result: ExportResult | null;
      error: string | null;
    }>(`/api/projects/${projectId}/export/jobs/${jobId}`),
  downloadUrl: (id: string, kind: string) => `${API_BASE}/api/projects/${id}/download/${kind}`,

  settings: () =>
    request<{ settings: Settings; storage: StorageInfo; status: { ffmpeg: boolean; edge_tts: boolean; llm_live: boolean } }>(
      "/api/settings"
    ),
  updateSettings: (body: Partial<Settings>) =>
    request<{ settings: Settings; ok: boolean }>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  testSettings: (body: Partial<Settings>) =>
    request<ConnectionTest>("/api/settings/test", {
      method: "POST",
      body: JSON.stringify(body),
    }),
};
