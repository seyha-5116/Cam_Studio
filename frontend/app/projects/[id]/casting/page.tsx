"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  AudioLines,
  BadgeCheck,
  Loader2,
  Mic2,
  Play,
  RefreshCw,
  Save,
  Sparkles,
  UserRound,
  Volume2,
  Wand2,
} from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { StoryTitleCard } from "@/components/StoryTitleCard";
import { StepRail } from "@/components/StepRail";
import { AudioButton } from "@/components/AudioButton";
import { EmptyState } from "@/components/EmptyState";
import { useToast } from "@/components/ToastProvider";
import { api, assetUrl } from "@/lib/api";
import { FALLBACK_META } from "@/lib/meta";
import type { Meta, ProjectPayload, Speaker } from "@/lib/types";
import { cn } from "@/lib/utils";

const PRESET_LABEL: Record<string, string> = {
  child: "កុមារ",
  youth: "យុវវ័យ",
  adult: "ពេញវ័យ",
  elder: "មនុស្សចាស់",
};

const AVATAR_ICON = [Mic2, UserRound, AudioLines];

export default function CastingPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id as string;
  const router = useRouter();
  const { toast } = useToast();

  const [payload, setPayload] = useState<ProjectPayload | null>(null);
  const [meta, setMeta] = useState<Meta>(FALLBACK_META);
  const [loading, setLoading] = useState(true);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [provider, setProvider] = useState<string>("");
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timers = useRef<Record<string, number>>({});

  useEffect(() => {
    let alive = true;
    Promise.all([
      api.getProject(id),
      api.meta().catch(() => FALLBACK_META),
    ])
      .then(([data, metaData]) => {
        if (!alive) return;
        setPayload(data);
        setMeta(metaData);
      })
      .catch((err) => {
        if (alive) toast("error", err instanceof Error ? err.message : "រកមិនឃើញគម្រោង");
      })
      .finally(() => alive && setLoading(false));

    return () => {
      alive = false;
      audioRef.current?.pause();
      Object.values(timers.current).forEach((timer) => window.clearTimeout(timer));
    };
  }, [id, toast]);

  const updateLocal = (speakerId: string, patch: Partial<Speaker>) => {
    setPayload((current) =>
      current
        ? {
            ...current,
            speakers: current.speakers.map((spk) =>
              spk.id === speakerId ? { ...spk, ...patch } : spk
            ),
          }
        : current
    );
  };

  const persist = async (speakerId: string, patch: Partial<Speaker>) => {
    updateLocal(speakerId, patch);
    setSaving(speakerId);
    try {
      const updated = await api.patchSpeaker(speakerId, patch);
      updateLocal(speakerId, updated);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "មិនអាចរក្សាទុកបានទេ");
    } finally {
      setSaving(null);
    }
  };

  const persistDebounced = (speakerId: string, patch: Partial<Speaker>) => {
    updateLocal(speakerId, patch);
    if (timers.current[speakerId]) window.clearTimeout(timers.current[speakerId]);
    timers.current[speakerId] = window.setTimeout(() => persist(speakerId, patch), 550);
  };

  const preview = async (speaker: Speaker) => {
    audioRef.current?.pause();
    setPreviewing(speaker.id);
    try {
      const result = await api.previewSpeaker(speaker.id, {
        voice: speaker.voice,
        preset: speaker.preset,
      });
      setProvider(result.provider);
      updateLocal(speaker.id, { sample_url: result.url });
      const audio = new Audio(assetUrl(result.url));
      audioRef.current = audio;
      audio.onended = () => setPreviewing(null);
      audio.onerror = () => {
        setPreviewing(null);
        toast("error", "មិនអាចលេងសំឡេងបានទេ");
      };
      await audio.play();
    } catch (err) {
      setPreviewing(null);
      toast("error", err instanceof Error ? err.message : "មិនអាចបង្កើតសំឡេងសាកល្បងបានទេ");
    }
  };

  if (loading) {
    return (
      <div className="page-enter">
        <div className="skeleton mb-6 h-10 w-64 rounded-xl" />
        <div className="grid gap-5 lg:grid-cols-2">
          {[0, 1].map((i) => (
            <div key={i} className="panel p-5">
              <div className="skeleton h-16 w-16 rounded-2xl" />
              <div className="skeleton mt-4 h-4 w-1/2" />
              <div className="skeleton mt-3 h-20 w-full" />
              <div className="skeleton mt-3 h-9 w-full" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!payload) {
    return (
      <EmptyState
        title="រកមិនឃើញគម្រោង"
        description="គម្រោងនេះអាចត្រូវបានលុប ឬមិនទាន់មានសំឡេង។"
        action={
          <Link href="/projects" className="btn btn-primary btn-sm">
            <ArrowLeft size={13} /> ត្រឡប់ទៅគម្រោង
          </Link>
        }
      />
    );
  }

  const { project, speakers, segments } = payload;
  const sourceUrl =
    project.source_path && project.source_type !== "demo"
      ? assetUrl(`/media/projects/${project.id}/${project.source_path}`)
      : null;

  return (
    <div className="page-enter">
      <StepRail active={2} />
      <PageHeader
        eyebrow="ជ្រើសសំឡេង"
        title="ជ្រើសសំឡេងតួអង្គ"
        description="សូមពិនិត្យភេទ និងវ័យរបស់តួអង្គនីមួយៗ ហើយជ្រើសសំឡេងខ្មែរដែលត្រូវគ្នា។"
        actions={
          <>
            <Link href={`/projects/${project.id}/processing`} className="btn btn-ghost btn-sm">
              <ArrowLeft size={13} />
              <span className="font-khmer">ត្រឡប់</span>
            </Link>
            <Link href={`/projects/${project.id}/editor`} className="btn btn-primary btn-sm">
              <span className="font-khmer">បន្តទៅ Editor</span>
              <ArrowRight size={14} />
            </Link>
          </>
        }
      />

      <StoryTitleCard project={project} />

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <span className="chip chip-jade">
          <BadgeCheck size={11} /> {speakers.length} តួអង្គ
        </span>
        <span className="chip">{segments.length} ប្រយោគ</span>
        <span className="chip chip-aqua">
          <Sparkles size={11} /> AI profile
        </span>
        {provider && (
          <span className="chip chip-gold">
            <Volume2 size={11} /> {provider === "edge" ? "Edge TTS" : "Demo voice"}
          </span>
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        {speakers.map((speaker, index) => {
          const Avatar = AVATAR_ICON[index % AVATAR_ICON.length];
          const ownSegments = segments.filter((seg) => seg.speaker_id === speaker.id);
          const sample = ownSegments[0];
          const isPreviewing = previewing === speaker.id;
          return (
            <div
              key={speaker.id}
              className="panel relative overflow-hidden p-5 fade-up"
              style={{ "--d": `${index * 90}ms` } as React.CSSProperties}
            >
              <div
                className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full blur-3xl"
                style={{ background: `${speaker.color}22` }}
              />
              <div className="relative flex items-start gap-3.5">
                <div
                  className="relative grid h-14 w-14 shrink-0 place-items-center rounded-2xl border text-white"
                  style={{
                    borderColor: `${speaker.color}55`,
                    background: `linear-gradient(135deg, ${speaker.color}33, ${speaker.color}0a)`,
                    color: speaker.color,
                  }}
                >
                  <Avatar size={22} />
                  <span className="absolute -bottom-1 -right-1 grid h-5 w-5 place-items-center rounded-full border border-[#0b0f14] bg-emerald-400 text-emerald-950">
                    <BadgeCheck size={11} />
                  </span>
                </div>
                <div className="min-w-0 flex-1">
                  <input
                    defaultValue={speaker.label}
                    onBlur={(event) => {
                      const value = event.target.value.trim();
                      if (value && value !== speaker.label) persist(speaker.id, { label: value });
                    }}
                    className="w-full rounded-lg border border-transparent bg-transparent px-1 py-0.5 font-khmer text-[15px] font-medium text-white/90 transition hover:border-white/10 hover:bg-white/[0.03] focus:border-emerald-400/40 focus:bg-black/30 focus:outline-none"
                  />
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <span className="chip text-[9.5px]">
                      {speaker.gender === "female"
                        ? "ស្រី"
                        : speaker.gender === "male"
                          ? "ប្រុស"
                          : "មិនទាន់កំណត់"}
                    </span>
                    <span className="chip text-[9.5px]">
                      {PRESET_LABEL[speaker.age_group] || speaker.age_group}
                    </span>
                    <span className="chip chip-jade text-[9.5px]">
                      {ownSegments.length} ប្រយោគ
                    </span>
                    {saving === speaker.id && (
                      <span className="chip chip-gold text-[9.5px]">
                        <Loader2 size={9} className="animate-spin" /> កំពុងរក្សាទុក
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {sample && (
                <div className="relative mt-4 rounded-2xl border border-white/[0.06] bg-black/25 px-3.5 py-3">
                  <div className="text-[11px] text-white/35">
                    Sample line
                  </div>
                  <div className="mt-1 line-clamp-2 font-khmer text-[12.5px] leading-relaxed text-white/65">
                    {sample.text_km_final || sample.text_km_draft}
                  </div>
                </div>
              )}

              <div className="relative mt-4">
                <label className="mb-1.5 block font-khmer text-[11px] text-white/45">
                  ភេទតួអង្គ
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(["female", "male"] as const).map((gender) => (
                    <button
                      key={gender}
                      type="button"
                      onClick={() => persist(speaker.id, { gender })}
                      className={cn(
                        "rounded-lg border px-3 py-1.5 font-khmer text-[11.5px] transition-all",
                        speaker.gender === gender
                          ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                          : "border-white/[0.07] bg-white/[0.02] text-white/40 hover:border-white/15 hover:text-white/70"
                      )}
                    >
                      {gender === "female" ? "ស្រី" : "ប្រុស"}
                    </button>
                  ))}
                  {speaker.gender === "unknown" && (
                    <span className="chip chip-gold text-[9.5px]">មិនទាន់កំណត់</span>
                  )}
                </div>
                {speaker.gender === "unknown" && (
                  <p className="mt-1.5 font-khmer text-[11px] leading-relaxed text-amber-200/75">
                    ជ្រើសភេទ ដើម្បីធានាថាសំឡេងខ្មែរត្រូវនឹងតួអង្គ។
                  </p>
                )}
              </div>

              <div className="relative mt-4 grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block font-khmer text-[11px] text-white/45">
                    សំឡេងខ្មែរ
                  </label>
                  <select
                    value={speaker.voice}
                    onChange={(event) =>
                      persist(speaker.id, {
                        voice: event.target.value,
                        gender: event.target.value.includes("Sreymom") ? "female" : "male",
                      })
                    }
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
                  <label className="mb-1.5 block font-khmer text-[11px] text-white/45">
                    វ័យ / ស្ទីល
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {meta.presets.map((preset) => (
                      <button
                        key={preset.id}
                        onClick={() => persist(speaker.id, { preset: preset.id })}
                        className={cn(
                          "rounded-lg border px-2 py-1.5 font-khmer text-[11.5px] transition-all",
                          speaker.preset === preset.id
                            ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                            : "border-white/[0.07] bg-white/[0.02] text-white/40 hover:border-white/15 hover:text-white/70"
                        )}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="relative mt-4 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-4">
                <button
                  onClick={() => preview(speaker)}
                  disabled={isPreviewing}
                  className={cn(
                    "btn btn-soft btn-sm",
                    isPreviewing && "border-emerald-400/50 bg-emerald-400/15"
                  )}
                >
                  {isPreviewing ? (
                    <>
                      <span className="flex items-end gap-[2px] text-emerald-300">
                        {[0, 1, 2, 3].map((i) => (
                          <span
                            key={i}
                            className="wave-bar h-3"
                            style={{ animationDelay: `${i * 0.1}s` }}
                          />
                        ))}
                      </span>
                      <span className="font-khmer">កំពុងលេង…</span>
                    </>
                  ) : (
                    <>
                      <Play size={13} />
                      <span className="font-khmer">សាកល្បងសំឡេងខ្មែរ</span>
                    </>
                  )}
                </button>
                {sourceUrl ? (
                  <AudioButton src={sourceUrl} label="សំឡេងដើម" compact />
                ) : (
                  <button className="btn btn-ghost btn-sm" disabled title="គ្មានឯកសារដើម">
                    <Volume2 size={13} className="opacity-50" />
                    <span className="font-khmer opacity-50">សំឡេងដើម</span>
                  </button>
                )}
                <span className="ml-auto flex items-center gap-1 text-[9.5px] text-white/25">
                  <Wand2 size={11} />
                  AI profile
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <div className="panel mt-6 flex flex-wrap items-center justify-between gap-4 p-4 sm:px-5">
        <div className="flex items-center gap-2 text-[11px] text-white/35">
          <RefreshCw size={13} className="text-emerald-400/70" />
          <span className="font-khmer">
            អាចកែសំឡេងតួអង្គម្តងទៀតបានគ្រប់ពេលនៅក្នុង Editor។
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Link href={`/projects/${project.id}/editor`} className="btn btn-ghost btn-sm">
            <Save size={13} />
            <span className="font-khmer">រក្សាទុក</span>
          </Link>
          <Link href={`/projects/${project.id}/editor`} className="btn btn-primary btn-sm">
            <span className="font-khmer">បន្តទៅ Editor</span>
            <ArrowRight size={14} />
          </Link>
        </div>
      </div>
    </div>
  );
}
