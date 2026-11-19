"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, RefreshCw, Sparkles } from "lucide-react";
import { api } from "@/lib/api";
import type { Project } from "@/lib/types";
import { useToast } from "@/components/ToastProvider";

type Props = Pick<Project, "id" | "title" | "story_title" | "story_title_status" | "story_title_error" | "status">;

export function StoryTitleCard({ project }: { project: Props }) {
  const { toast } = useToast();
  const [title, setTitle] = useState(project.story_title || "");
  const [status, setStatus] = useState<Project["story_title_status"]>(project.story_title_status || "pending");
  const [error, setError] = useState(project.story_title_error || "");

  useEffect(() => {
    setTitle(project.story_title || "");
    setStatus(project.story_title_status || "pending");
    setError(project.story_title_error || "");
  }, [project.story_title, project.story_title_status, project.story_title_error]);

  const refresh = useCallback(async () => {
    try {
      const result = await api.getProject(project.id);
      setTitle(result.project.story_title || "");
      setStatus(result.project.story_title_status || "pending");
      setError(result.project.story_title_error || "");
    } catch {
      // A failed status refresh should not interrupt editing or casting.
    }
  }, [project.id]);

  useEffect(() => {
    if (project.status !== "ready" && project.status !== "exported") return;
    if (status !== "generating") return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2500);
    return () => window.clearInterval(timer);
  }, [project.status, refresh, status]);

  const generate = async () => {
    setStatus("generating");
    setError("");
    try {
      const result = await api.generateStoryTitle(project.id);
      setTitle(result.story_title || "");
      setStatus(result.story_title_status || "generating");
      setError(result.story_title_error || "");
      if (!result.ok && result.story_title_status !== "generating") {
        toast("error", result.story_title_error || "មិនអាចបង្កើតចំណងជើងបានទេ");
      }
    } catch (err) {
      setStatus("failed");
      setError(err instanceof Error ? err.message : "មិនអាចបង្កើតចំណងជើងបានទេ");
    }
  };

  if (project.status !== "ready" && project.status !== "exported") return null;

  return (
    <section className="panel mb-5 p-4 sm:p-5" aria-live="polite">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-cyan-300/20 bg-cyan-300/[0.08] text-cyan-200">
            {status === "generating" ? <Loader2 size={17} className="animate-spin" /> : <Sparkles size={17} />}
          </div>
          <div className="min-w-0">
            <div className="font-khmer text-[12px] text-white/45">ចំណងជើងសាច់រឿង</div>
            {title ? (
              <h2 className="mt-1 break-words font-khmer text-lg font-semibold text-white/90">{title}</h2>
            ) : status === "generating" ? (
              <p className="mt-1 font-khmer text-sm text-cyan-100/75">កំពុងស្នើចំណងជើងពីអត្ថបទបកប្រែ…</p>
            ) : (
              <p className="mt-1 font-khmer text-sm text-white/65">បង្កើតចំណងជើងខ្មែរដែលផ្អែកលើសន្ទនាក្នុងរឿង។</p>
            )}
            {error && status !== "generating" && (
              <p className="mt-1 font-khmer text-xs leading-relaxed text-amber-200/75">{error}</p>
            )}
            {title && <p className="mt-1 font-khmer text-[11px] text-white/35">ចំណងជើងដើម៖ {project.title}</p>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {status === "unavailable" && (
            <Link href="/settings" className="btn btn-ghost btn-sm font-khmer">កំណត់ AI</Link>
          )}
          <button className="btn btn-ghost btn-sm" onClick={generate} disabled={status === "generating"}>
            {status === "generating" ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            <span className="font-khmer">{title ? "បង្កើតម្ដងទៀត" : "បង្កើតចំណងជើង"}</span>
          </button>
        </div>
      </div>
    </section>
  );
}
