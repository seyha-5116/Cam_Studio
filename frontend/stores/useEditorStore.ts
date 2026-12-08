import { create } from "zustand";
import { api } from "@/lib/api";
import type { GlossaryEntry, ProjectPayload, Segment, Speaker } from "@/lib/types";

type SaveState = "saving" | "saved" | "error";

interface EditorState {
  payload: ProjectPayload | null;
  loading: boolean;
  error: string | null;
  selectedId: number | null;
  query: string;
  speakerFilter: string;
  refineMode: string;
  saveStates: Record<number, SaveState>;
  lastSavedAt: number | null;

  load: (projectId: string) => Promise<void>;
  select: (id: number | null) => void;
  setQuery: (value: string) => void;
  setSpeakerFilter: (value: string) => void;
  setRefineMode: (value: string) => void;

  patchLocal: (id: number, patch: Partial<Segment>) => void;
  persistSegment: (
    id: number,
    patch: Partial<Pick<Segment, "text_km_final" | "text_zh" | "speaker_id" | "locked">>
  ) => Promise<void>;
  refineSegment: (id: number, mode?: string) => Promise<void>;
  refineAll: (mode: string) => Promise<number>;
  regenerateTts: (id: number) => Promise<void>;
  updateSpeaker: (id: string, patch: Partial<Speaker>) => Promise<void>;
  saveGlossary: (entries: GlossaryEntry[]) => Promise<void>;
  setProjectStatus: (status: string) => void;
}

export const useEditorStore = create<EditorState>((set, get) => ({
  payload: null,
  loading: false,
  error: null,
  selectedId: null,
  query: "",
  speakerFilter: "all",
  refineMode: "natural",
  saveStates: {},
  lastSavedAt: null,

  load: async (projectId) => {
    // F17: clear the stale payload (and any previous error) up front, so
    // switching projects never briefly shows the old project's segments
    // while the new one loads. The store already exposes `error` and
    // `load`, so the editor page can render a Retry button that simply
    // calls `load(id)` again — load() is safely re-callable because it
    // resets state at the start of every call.
    set({ loading: true, error: null, payload: null });
    try {
      const payload = await api.getProject(projectId);
      set({
        payload,
        loading: false,
        selectedId: payload.segments[0]?.id ?? null,
      });
    } catch (err) {
      set({ loading: false, error: err instanceof Error ? err.message : "មានបញ្ហា" });
    }
  },

  select: (id) => set({ selectedId: id }),
  setQuery: (query) => set({ query }),
  setSpeakerFilter: (speakerFilter) => set({ speakerFilter }),
  setRefineMode: (refineMode) => set({ refineMode }),

  patchLocal: (id, patch) => {
    const payload = get().payload;
    if (!payload) return;
    set({
      payload: {
        ...payload,
        segments: payload.segments.map((seg) => (seg.id === id ? { ...seg, ...patch } : seg)),
      },
    });
  },

  persistSegment: async (id, patch) => {
    set((state) => ({ saveStates: { ...state.saveStates, [id]: "saving" } }));
    try {
      const updated = await api.patchSegment(id, patch);
      const payload = get().payload;
      if (payload) {
        set({
          payload: {
            ...payload,
            segments: payload.segments.map((seg) => (seg.id === id ? { ...seg, ...updated } : seg)),
          },
        });
      }
      set((state) => ({
        saveStates: { ...state.saveStates, [id]: "saved" },
        lastSavedAt: Date.now(),
      }));
      window.setTimeout(() => {
        set((state) => {
          if (state.saveStates[id] !== "saved") return state;
          const next = { ...state.saveStates };
          delete next[id];
          return { saveStates: next };
        });
      }, 1800);
    } catch (err) {
      set((state) => ({ saveStates: { ...state.saveStates, [id]: "error" } }));
      throw err;
    }
  },

  refineSegment: async (id, mode) => {
    const selectedMode = mode || get().refineMode;
    const updated = await api.refineSegment(id, selectedMode);
    const payload = get().payload;
    if (payload) {
      set({
        payload: {
          ...payload,
          segments: payload.segments.map((seg) => (seg.id === id ? { ...seg, ...updated } : seg)),
        },
      });
    }
  },

  refineAll: async (mode) => {
    const payload = get().payload;
    if (!payload) return 0;
    const result = await api.refineAll(payload.project.id, mode);
    set({
      payload: { ...payload, segments: result.segments, segment_count: result.segments.length },
    });
    return result.updated;
  },

  regenerateTts: async (id) => {
    const segment = get().payload?.segments.find((s) => s.id === id);
    if (!segment) return;
    set((state) => ({ saveStates: { ...state.saveStates, [id]: "saving" } }));
    try {
      const updated = await api.segmentTts(id);
      const payload = get().payload;
      if (payload) {
        set({
          payload: {
            ...payload,
            segments: payload.segments.map((seg) => (seg.id === id ? { ...seg, ...updated } : seg)),
          },
        });
      }
      set((state) => ({
        saveStates: { ...state.saveStates, [id]: "saved" },
        lastSavedAt: Date.now(),
      }));
      window.setTimeout(() => {
        set((state) => {
          const next = { ...state.saveStates };
          delete next[id];
          return { saveStates: next };
        });
      }, 1500);
    } catch (err) {
      set((state) => ({ saveStates: { ...state.saveStates, [id]: "error" } }));
      throw err;
    }
  },

  updateSpeaker: async (id, patch) => {
    const updated = await api.patchSpeaker(id, patch);
    const payload = get().payload;
    if (payload) {
      set({
        payload: {
          ...payload,
          speakers: payload.speakers.map((spk) => (spk.id === id ? { ...spk, ...updated } : spk)),
        },
      });
    }
  },

  saveGlossary: async (entries) => {
    const payload = get().payload;
    if (!payload) return;
    const result = await api.saveGlossary(payload.project.id, entries);
    set({ payload: { ...payload, glossary: result.entries } });
  },

  setProjectStatus: (status) => {
    const payload = get().payload;
    if (!payload) return;
    set({ payload: { ...payload, project: { ...payload.project, status: status as never } } });
  },
}));
