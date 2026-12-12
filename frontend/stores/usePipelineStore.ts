import { create } from "zustand";
import type { PipelineSnapshot } from "@/lib/editorPipeline";

type PipelineStore = {
  snapshot: PipelineSnapshot | null;
  setSnapshot: (snapshot: PipelineSnapshot) => void;
};

/**
 * The one pipeline store for the reference-layout editor. The page derives
 * a snapshot with selectPipelineSnapshot whenever project/counts/health
 * change; monitor, top bar, timeline and status all read this same object.
 */
export const usePipelineStore = create<PipelineStore>((set) => ({
  snapshot: null,
  setSnapshot: (snapshot) => set({ snapshot }),
}));
