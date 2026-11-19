"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Clapperboard,
  FolderOpen,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Wand2,
} from "lucide-react";
import { ProjectCard } from "@/components/ProjectCard";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { Modal } from "@/components/Modal";
import { useToast } from "@/components/ToastProvider";
import { api } from "@/lib/api";
import type { Project } from "@/lib/types";
import { cn } from "@/lib/utils";

const FILTERS = [
  { id: "all", label: "ទាំងអស់" },
  { id: "processing", label: "កំពុងដំណើរការ" },
  { id: "ready", label: "រួចរាល់" },
  { id: "exported", label: "បាននាំចេញ" },
  { id: "failed", label: "បរាជ័យ" },
];

export default function ProjectsPage() {
  const { toast } = useToast();
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [pendingDelete, setPendingDelete] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async (soft = false) => {
    if (soft) setRefreshing(true);
    try {
      const data = await api.listProjects();
      setProjects(data.projects);
    } catch (error) {
      if (!soft) {
        toast("error", error instanceof Error ? error.message : "មិនអាចទាញគម្រោងបានទេ");
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [toast]);

  useEffect(() => {
    load();
    const timer = window.setInterval(() => load(true), 7000);
    return () => window.clearInterval(timer);
  }, [load]);

  const filtered = useMemo(() => {
    return projects.filter((project) => {
      const matchesFilter =
        filter === "all" ||
        (filter === "processing"
          ? project.status === "processing" || project.status === "queued"
          : filter === "ready"
            ? project.status === "ready" || project.status === "exported"
            : project.status === filter);
      const titleSearch = `${project.story_title || ""} ${project.title}`.toLowerCase();
      const matchesQuery = titleSearch.includes(query.trim().toLowerCase());
      return matchesFilter && matchesQuery;
    });
  }, [projects, filter, query]);

  const stats = useMemo(
    () => [
      {
        label: "គម្រោងសរុប",
        value: projects.length,
        icon: FolderOpen,
        tone: "text-emerald-300",
      },
      {
        label: "កំពុងដំណើរការ",
        value: projects.filter((p) => p.status === "processing" || p.status === "queued").length,
        icon: Loader2,
        tone: "text-cyan-300",
      },
      {
        label: "រួចរាល់",
        value: projects.filter((p) => p.status === "ready" || p.status === "exported").length,
        icon: CheckCircle2,
        tone: "text-emerald-300",
      },
    ],
    [projects]
  );

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await api.deleteProject(pendingDelete.id);
      setProjects((current) => current.filter((p) => p.id !== pendingDelete.id));
      toast("success", "បានលុបគម្រោង", "ជោគជ័យ");
      setPendingDelete(null);
    } catch (error) {
      toast("error", error instanceof Error ? error.message : "មិនអាចលុបបានទេ");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="page-enter">
      <PageHeader
        eyebrow="ការងារ"
        title="គម្រោងរបស់អ្នក"
        description="គ្រប់គ្រងគម្រោង dubbing ទាំងអស់ — តាមដានដំណើរការ បើក editor និងនាំចេញ។"
        actions={
          <>
            <button
              onClick={() => load(true)}
              className="btn btn-ghost btn-sm"
              disabled={refreshing}
            >
              <RefreshCw size={13} className={refreshing ? "animate-spin" : ""} />
              <span className="font-khmer">ធ្វើឱ្យស្រស់</span>
            </button>
            <Link href="/" className="btn btn-primary btn-sm">
              <Plus size={14} />
              <span className="font-khmer">គម្រោងថ្មី</span>
            </Link>
          </>
        }
      />

      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        {stats.map((stat, index) => {
          const Icon = stat.icon;
          return (
            <div
              key={stat.label}
              className="panel flex items-center gap-3 p-4 fade-up"
              style={{ "--d": `${index * 70}ms` } as React.CSSProperties}
            >
              <div className="grid h-10 w-10 place-items-center rounded-xl border border-white/[0.07] bg-white/[0.03]">
                <Icon size={17} className={stat.tone} />
              </div>
              <div>
                <div className="text-[20px] font-semibold leading-none text-white">{stat.value}</div>
                <div className="mt-1 font-khmer text-[12px] text-white/35">{stat.label}</div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/30"
          />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="ស្វែងរកគម្រោង…"
            className="input pl-9"
          />
        </div>
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              onClick={() => setFilter(item.id)}
              className={cn(
                "shrink-0 rounded-full border px-3 py-1.5 font-khmer text-[11px] transition-all",
                filter === item.id
                  ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                  : "border-white/[0.07] bg-white/[0.02] text-white/40 hover:border-white/15 hover:text-white/70"
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="panel overflow-hidden p-3">
              <div className="skeleton h-[112px] w-full rounded-2xl" />
              <div className="skeleton mt-4 h-3.5 w-2/3" />
              <div className="skeleton mt-2 h-2.5 w-1/2" />
            </div>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={projects.length === 0 ? Clapperboard : Wand2}
          title={projects.length === 0 ? "មិនទាន់មានគម្រោង" : "រកមិនឃើញគម្រោង"}
          description={
            projects.length === 0
              ? "បង្កើតគម្រោងដំបូងរបស់អ្នក ដើម្បីចាប់ផ្តើមបកប្រែវីដេអូចិនទៅជាសំឡេងខ្មែរ។"
              : "សូមកែលម្អការស្វែងរក ឬតម្រងរបស់អ្នក។"
          }
          action={
            <Link href="/" className="btn btn-primary btn-sm">
              <Plus size={13} />
              <span className="font-khmer">បង្កើតគម្រោងថ្មី</span>
            </Link>
          }
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {filtered.map((project) => (
            <ProjectCard key={project.id} project={project} onDelete={setPendingDelete} />
          ))}
        </div>
      )}

      <Modal
        open={Boolean(pendingDelete)}
        onClose={() => !deleting && setPendingDelete(null)}
        title="លុបគម្រោង?"
        description="សកម្មភាពនេះមិនអាចត្រឡប់វិញបានទេ។ ឯកសារ សំឡេង និង subtitle ទាំងអស់នឹងត្រូវលុប។"
        size="sm"
        footer={
          <>
            <button
              onClick={() => setPendingDelete(null)}
              className="btn btn-ghost btn-sm"
              disabled={deleting}
            >
              បោះបង់
            </button>
            <button onClick={confirmDelete} className="btn btn-danger btn-sm" disabled={deleting}>
              {deleting ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
              <span className="font-khmer">លុបគម្រោង</span>
            </button>
          </>
        }
      >
        <div className="flex items-center gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.02] p-3.5">
          <div className="grid h-10 w-10 place-items-center rounded-xl border border-rose-400/20 bg-rose-400/10 text-rose-300">
            <Trash2 size={17} />
          </div>
          <div className="min-w-0">
            <div className="truncate font-khmer text-[13px] text-white/85">
              {pendingDelete?.title}
            </div>
            <div className="text-[12px] text-white/30">{pendingDelete?.id}</div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
