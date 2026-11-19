"use client";

import Link from "next/link";
import { ArrowUpRight, Clock3, Film, Link2, Music2, Trash2 } from "lucide-react";
import type { Project } from "@/lib/types";
import { accentFor, cn, formatTime, statusLabel } from "@/lib/utils";
import { StatusBadge } from "./StatusBadge";

function hrefFor(project: Project) {
  if (project.status === "ready") return `/projects/${project.id}/casting`;
  if (project.status === "exported") return `/projects/${project.id}/export`;
  if (project.status === "queued" || project.status === "processing") {
    return `/projects/${project.id}/processing`;
  }
  return `/projects/${project.id}/processing`;
}

const SourceIcon = { upload: Film, url: Link2, demo: Music2 };

export function ProjectCard({
  project,
  onDelete,
}: {
  project: Project;
  onDelete?: (project: Project) => void;
}) {
  const Source = SourceIcon[project.source_type] || Film;
  const busy = project.status === "processing" || project.status === "queued";
  return (
    <div className="group relative">
      <Link
        href={hrefFor(project)}
        className="glow-border block overflow-hidden rounded-3xl border border-white/[0.07] bg-white/[0.025] transition-all duration-300 hover:-translate-y-1 hover:border-white/15 hover:bg-white/[0.04] hover:shadow-[0_30px_70px_-35px_rgba(0,0,0,0.9)]"
      >
        <div
          className={cn(
            "relative h-[112px] overflow-hidden bg-gradient-to-br",
            accentFor(project.id)
          )}
        >
          <div className="absolute inset-0 grid-bg opacity-40" />
          <div className="absolute -right-8 -top-10 h-32 w-32 rounded-full bg-white/10 blur-2xl" />
          <div className="absolute left-4 top-4 flex h-9 w-9 items-center justify-center rounded-xl border border-white/20 bg-black/25 backdrop-blur-md">
            <Source size={15} className="text-white/80" />
          </div>
          <div className="absolute bottom-3 left-4 flex items-end gap-[3px] text-white/60">
            {[9, 16, 7, 22, 12, 26, 10, 18, 6, 14, 9, 20].map((h, i) => (
              <span
                key={i}
                className="w-[2.5px] rounded-full bg-current transition-all duration-500 group-hover:opacity-100"
                style={{
                  height: h,
                  opacity: 0.45 + (i % 4) * 0.13,
                  transitionDelay: `${i * 18}ms`,
                }}
              />
            ))}
          </div>
          <div className="absolute right-3 top-3">
            <StatusBadge status={project.status} />
          </div>
        </div>
        <div className="p-4">
          <div className="flex items-start justify-between gap-3">
            <h3 className="line-clamp-1 font-khmer text-[14px] font-medium text-white/90 transition group-hover:text-white">
              {(project.status === "ready" || project.status === "exported")
                ? project.story_title || project.title
                : project.title}
            </h3>
            <ArrowUpRight
              size={15}
              className="mt-0.5 shrink-0 text-white/25 transition group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-emerald-300"
            />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[10.5px] text-white/35">
            <span className="inline-flex items-center gap-1">
              <Clock3 size={11} />
              {formatTime(project.duration || 0)}
            </span>
            <span className="h-1 w-1 rounded-full bg-white/20" />
            <span className="uppercase tracking-wide">{project.language}</span>
            <span className="h-1 w-1 rounded-full bg-white/20" />
            <span className="font-khmer">{project.style}</span>
          </div>
          {busy && (
            <div className="mt-3">
              <div className="h-1 overflow-hidden rounded-full bg-white/[0.06]">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-cyan-400 transition-all duration-500"
                  style={{ width: `${Math.max(4, project.progress)}%` }}
                />
              </div>
              <div className="mt-1.5 flex justify-between text-[9.5px] text-white/30">
                <span>{statusLabel(project.status)}</span>
                <span>{project.progress}%</span>
              </div>
            </div>
          )}
        </div>
      </Link>
      {onDelete && (
        <button
          onClick={(event) => {
            event.preventDefault();
            onDelete(project);
          }}
          className="absolute -bottom-2 right-3 grid h-8 w-8 place-items-center rounded-lg border border-white/10 bg-[#0b0f14] text-white/30 opacity-0 transition hover:border-rose-400/30 hover:text-rose-300 group-hover:opacity-100"
          aria-label="លុបគម្រោង"
        >
          <Trash2 size={13} />
        </button>
      )}
    </div>
  );
}
