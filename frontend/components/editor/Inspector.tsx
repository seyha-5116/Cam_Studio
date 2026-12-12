"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  Clock3,
  Loader2,
  Lock,
  LockOpen,
  Play,
  RefreshCw,
  Sparkles,
  Volume2,
  Wand2,
} from "lucide-react";
import { AutoTextarea } from "@/components/AutoTextarea";
import { AudioButton } from "@/components/AudioButton";
import { useToast } from "@/components/ToastProvider";
import { api, assetUrl } from "@/lib/api";
import type { Segment, Speaker } from "@/lib/types";
import { cn, formatTime } from "@/lib/utils";

export function Inspector({
  segment,
  speakers,
  refineMode,
  onRefineMode,
  onRefine,
  onRefineAllClick,
  onRegen,
  onToggleLock,
  onSpeakerChange,
  onTextChange,
  glossaryCount,
  onOpenGlossary,
  projectId,
  onSelectFirst,
}: {
  segment: Segment | null;
  speakers: Speaker[];
  refineMode: string;
  onRefineMode: (mode: string) => void;
  onRefine: (segment: Segment) => void;
  onRefineAllClick: () => void;
  onRegen: (segment: Segment) => void;
  onToggleLock: (segment: Segment) => void;
  onSpeakerChange: (segment: Segment, speakerId: string) => void;
  onTextChange: (id: number, text: string) => void;
  glossaryCount: number;
  onOpenGlossary: () => void;
  projectId: string;
  /** Select the first line (Phase 8): the no-line-selected empty state offers it. */
  onSelectFirst?: () => void;
}) {
  const { toast } = useToast();
  const speaker = speakers.find((spk) => spk.id === segment?.speaker_id);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [previewing, setPreviewing] = useState(false);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
    };
  }, []);

  const previewSpeaker = async () => {
    if (!speaker) return;
    audioRef.current?.pause();
    setPreviewing(true);
    try {
      const result = await api.previewSpeaker(speaker.id, {
        voice: speaker.voice,
        preset: speaker.preset,
      });
      const audio = new Audio(assetUrl(result.url));
      audioRef.current = audio;
      audio.onended = () => setPreviewing(false);
      audio.onerror = () => setPreviewing(false);
      await audio.play();
    } catch (err) {
      setPreviewing(false);
      toast("error", err instanceof Error ? err.message : "មិនអាចបង្កើតសំឡេងសាកល្បងបានទេ");
    }
  };

  if (!segment) {
    return (
      <div className="panel flex min-h-[300px] flex-col items-center justify-center p-6 text-center">
        <div className="grid h-12 w-12 place-items-center rounded-2xl border border-white/10 bg-white/[0.03] text-white/35">
          <Wand2 size={19} />
        </div>
        <div className="mt-3 font-khmer text-sm text-white/60">ជ្រើសប្រយោគមួយ</div>
        <p className="mt-1 max-w-[220px] font-khmer text-xs leading-relaxed text-white/60">
          ចុចលើប្រយោគក្នុងបញ្ជី ឬ timeline ដើម្បីកែសម្រួលលម្អិត។
        </p>
        {onSelectFirst ? (
          <button
            type="button"
            onClick={onSelectFirst}
            className="btn btn-primary btn-sm mt-4"
            title="ជ្រើសប្រយោគដំបូង (Select first line)"
          >
            ជ្រើសប្រយោគដំបូង
          </button>
        ) : null}
      </div>
    );
  }

  // F27: map the real TTS statuses instead of collapsing everything
  // non-"ready" into "Pending" — a failed generation used to look like
  // it was still waiting.
  const ttsFailed = segment.tts_status === "failed" || segment.tts_status === "error";
  const ttsLabel =
    segment.tts_status === "ready" ? "Ready" : ttsFailed ? "Failed" : "Pending";

  return (
    <div className="panel overflow-hidden xl:sticky xl:top-24">
      <div className="relative border-b border-white/[0.06] px-4 py-3.5">
        <div className="pointer-events-none absolute -right-10 -top-16 h-32 w-32 rounded-full bg-emerald-400/10 blur-2xl" />
        <div className="relative flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="grid h-9 w-9 place-items-center rounded-xl border text-xs font-semibold"
              style={{
                borderColor: `${speaker?.color || "#34d399"}44`,
                background: `${speaker?.color || "#34d399"}18`,
                color: speaker?.color || "#34d399",
              }}
            >
              {segment.idx + 1}
            </span>
            <div className="min-w-0">
              <div className="font-khmer truncate text-sm font-semibold text-white/85">ប្រយោគលម្អិត</div>
              <div className="flex items-center gap-1.5 whitespace-nowrap text-xs text-white/60">
                <Clock3 size={11} className="shrink-0" />
                {formatTime(segment.start, true)} – {formatTime(segment.end, true)}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {segment.refined ? (
              <span className="chip chip-jade text-xs">Refined</span>
            ) : (
              <span className="chip text-xs">Draft</span>
            )}
            {segment.locked && <span className="chip chip-gold text-xs">Locked</span>}
          </div>
        </div>
      </div>

      <div className="space-y-5 p-4">
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="eyebrow">Source · ZH</span>
            <span className="text-xs text-white/60">Mandarin</span>
          </div>
          <div className="rounded-xl border border-white/[0.06] bg-black/25 px-3 py-2.5 text-xs leading-relaxed text-white/60">
            {segment.text_zh}
          </div>
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="eyebrow">Khmer script</span>
            <span className="text-xs text-white/60">
              {segment.locked ? "ចាក់សោ" : "កែបាន"}
            </span>
          </div>
          <AutoTextarea
            value={segment.text_km_final || segment.text_km_draft}
            onChange={(value) => onTextChange(segment.id, value)}
            disabled={segment.locked}
            minHeight={86}
            placeholder="អត្ថបទខ្មែរ…"
            className="text-sm"
          />
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <AudioButton
              src={segment.audio_url}
              label="ស្តាប់សំឡេង"
              compact
              onError={() => toast("error", "មិនអាចលេងសំឡេងបានទេ")}
            />
            <button
              onClick={() => onRegen(segment)}
              disabled={segment.locked}
              className="btn btn-ghost btn-sm shrink-0 disabled:opacity-40"
            >
              <RefreshCw size={12} />
              <span className="font-khmer">TTS ឡើងវិញ</span>
            </button>
            <button
              onClick={() => onToggleLock(segment)}
              title={segment.locked ? "ដោះសោ" : "ចាក់សោ"}
              aria-label={segment.locked ? "ដោះសោ" : "ចាក់សោ"}
              className={cn(
                "btn btn-ghost btn-sm shrink-0",
                segment.locked && "border-gold-400/25 text-gold-400"
              )}
            >
              {segment.locked ? <Lock size={12} /> : <LockOpen size={12} />}
            </button>
          </div>
        </div>

        <div className="hairline" />

        <div>
          <div className="mb-2 flex items-center gap-1.5">
            <Sparkles size={12} className="text-gold-400" />
            <span className="font-khmer text-sm text-white/60">Refine ភាសាខ្មែរ</span>
            <span className="ml-auto chip text-xs">{refineMode}</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {[
              { id: "natural", label: "ធម្មជាតិ" },
              { id: "short", label: "ខ្លីខ្លឹម" },
              { id: "emotional", label: "អារម្មណ៍" },
              { id: "formal", label: "ផ្លូវការ" },
            ].map((mode) => (
              <button
                key={mode.id}
                onClick={() => onRefineMode(mode.id)}
                className={cn(
                  "rounded-lg border px-2.5 py-2 font-khmer text-xs transition-all",
                  refineMode === mode.id
                    ? "border-gold-400/35 bg-gold-400/10 text-gold-400"
                    : "border-white/[0.07] bg-white/[0.02] text-white/40 hover:border-white/15 hover:text-white/70"
                )}
              >
                {mode.label}
              </button>
            ))}
          </div>
          <div className="mt-2.5 grid gap-2">
            <button
              onClick={() => onRefine(segment)}
              disabled={segment.locked}
              className="btn btn-soft btn-sm w-full disabled:opacity-40"
            >
              <Sparkles size={13} />
              <span className="font-khmer">Refine ប្រយោគនេះ</span>
            </button>
            <button onClick={onRefineAllClick} className="btn btn-ghost btn-sm w-full">
              <Wand2 size={13} />
              <span className="font-khmer">Refine ទាំងអស់</span>
            </button>
          </div>
        </div>

        <div className="hairline" />

        <div>
          <div className="mb-2 flex items-center gap-1.5">
            <Volume2 size={12} className="text-emerald-300" />
            <span className="font-khmer text-sm text-white/60">តួអង្គ & សំឡេង</span>
            <Link
              href={`/projects/${projectId}/casting`}
              className="ml-auto text-xs text-emerald-300/80 transition hover:text-emerald-200"
            >
              ប្តូរ
            </Link>
          </div>
          <select
            value={segment.speaker_id || ""}
            onChange={(event) => onSpeakerChange(segment, event.target.value)}
            className="select text-sm"
          >
            <option value="" disabled>
              ជ្រើសតួអង្គ
            </option>
            {speakers.map((spk) => (
              <option key={spk.id} value={spk.id}>
                {spk.label} — {spk.voice}
              </option>
            ))}
          </select>
          <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: speaker?.color, boxShadow: `0 0 8px ${speaker?.color}80` }}
              />
              <div
                className="truncate text-xs text-white/60"
                title={`${speaker?.label || "—"} · ${speaker?.voice || "—"}`}
              >
                {speaker?.label || "—"} · {speaker?.voice || "—"} ·{" "}
                {speaker?.gender === "female" ? "ស្រី" : speaker?.gender === "male" ? "ប្រុស" : "—"} ·{" "}
                {speaker?.preset || "adult"}
              </div>
            </div>
            <button
              onClick={previewSpeaker}
              disabled={!speaker || previewing}
              className="btn btn-ghost btn-sm shrink-0"
              title="សាកល្បងសំឡេង"
              aria-label="សាកល្បងសំឡេង"
            >
              {previewing ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Play size={12} />
              )}
              <span className="font-khmer text-xs">សាកល្បង</span>
            </button>
          </div>
        </div>

        <div className="hairline" />

        <button
          onClick={onOpenGlossary}
          className="flex w-full items-center gap-2.5 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5 text-left transition hover:border-white/15 hover:bg-white/[0.04]"
        >
          <div className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 bg-white/[0.03] text-cyan-300">
            <BookOpen size={14} />
          </div>
          <div className="flex-1">
            <div className="font-khmer text-xs text-white/70">វចនានុក្រមឈ្មោះ</div>
            <div className="text-xs text-white/60">{glossaryCount} ពាក្យ</div>
          </div>
          <ArrowUpRight size={13} className="text-white/60" />
        </button>

        <div className="grid grid-cols-2 gap-2">
          <div
            className={cn(
              "rounded-xl border px-2.5 py-2",
              ttsFailed
                ? "border-rose-400/25 bg-rose-400/[0.06]"
                : "border-white/[0.06] bg-black/20"
            )}
          >
            <div className="text-xs uppercase tracking-[0.14em] text-white/60">TTS</div>
            <div
              className={cn(
                "mt-1 flex items-center gap-1 text-xs",
                ttsFailed ? "text-rose-300" : "text-white/60"
              )}
              title={ttsFailed ? "ការបង្កើតសំឡេងបានបរាជ័យ — សូមចុច TTS ឡើងវិញ" : undefined}
            >
              <CheckCircle2
                size={12}
                className={ttsFailed ? "text-rose-400" : "text-emerald-400"}
              />
              {ttsLabel}
            </div>
          </div>
          <div className="rounded-xl border border-white/[0.06] bg-black/20 px-2.5 py-2">
            <div className="text-xs uppercase tracking-[0.14em] text-white/60">Duration</div>
            <div className="mt-1 text-xs tabular-nums text-white/60">
              {(segment.end - segment.start).toFixed(2)}s
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
