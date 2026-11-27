"use client";

import {
  Check,
  Flag,
  Loader2,
  Lock,
  LockOpen,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { AutoTextarea } from "@/components/AutoTextarea";
import { AudioButton } from "@/components/AudioButton";
import type { Segment, SegmentFlag, Speaker } from "@/lib/types";
import { cn, formatTime } from "@/lib/utils";

export function SegmentList({
  segments,
  speakers,
  selectedId,
  saveStates,
  flags = [],
  onSelect,
  onTextChange,
  onRefine,
  onRegen,
  onToggleLock,
  onSpeakerChange,
}: {
  segments: Segment[];
  speakers: Speaker[];
  selectedId: number | null;
  saveStates: Record<number, "saving" | "saved" | "error">;
  flags?: SegmentFlag[];
  onSelect: (id: number) => void;
  onTextChange: (id: number, text: string) => void;
  onRefine: (segment: Segment) => void;
  onRegen: (segment: Segment) => void;
  onToggleLock: (segment: Segment) => void;
  onSpeakerChange: (segment: Segment, speakerId: string) => void;
}) {
  const flagMap = flags.reduce<Record<number, SegmentFlag[]>>((acc, flag) => {
    (acc[flag.segment_id] ||= []).push(flag);
    return acc;
  }, {});

  return (
    <div className="panel">
      <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-4 py-3.5">
        <div>
          <div className="font-khmer text-sm font-semibold text-white/80">បញ្ជីប្រយោគ</div>
          <div className="text-xs text-white/60">
            {segments.length} ប្រយោគ · កែអត្ថបទដោយស្វ័យប្រវត្តិ
          </div>
        </div>
        <span className="chip shrink-0 text-xs">ខ្មែរ</span>
      </div>

      <div className="divide-y divide-white/[0.05]">
        {segments.map((segment) => {
          const speaker = speakers.find((spk) => spk.id === segment.speaker_id);
          const selected = segment.id === selectedId;
          const saveState = saveStates[segment.id];
          const segmentFlags = flagMap[segment.id] || [];
          return (
            <div
              key={segment.id}
              onClick={() => onSelect(segment.id)}
              className={cn(
                "segment-row group relative cursor-pointer px-4 py-4 transition-colors",
                segment.non_dialogue && "opacity-45",
                selected ? "bg-emerald-400/[0.045]" : "hover:bg-white/[0.02]"
              )}
            >
              {selected && (
                <span className="absolute inset-y-2 left-0 w-[2px] rounded-full bg-gradient-to-b from-emerald-400 to-cyan-400 shadow-[0_0_10px_rgba(52,211,153,0.8)]" />
              )}
              <div className="flex min-w-0 gap-3">
                <div className="flex w-9 shrink-0 flex-col items-center gap-1 pt-0.5">
                  <span
                    className="grid h-8 w-8 place-items-center rounded-lg border text-xs font-semibold"
                    style={{
                      borderColor: `${speaker?.color || "#34d399"}44`,
                      background: `${speaker?.color || "#34d399"}18`,
                      color: speaker?.color || "#34d399",
                    }}
                  >
                    {segment.idx + 1}
                  </span>
                  {saveState === "saving" ? (
                    <Loader2 size={11} className="animate-spin text-cyan-300" />
                  ) : saveState === "error" ? (
                    <span className="text-xs text-rose-400">!</span>
                  ) : saveState === "saved" ? (
                    <Check size={11} className="text-emerald-400" />
                  ) : null}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                    <select
                      value={segment.speaker_id || ""}
                      onClick={(event) => event.stopPropagation()}
                      onChange={(event) => onSpeakerChange(segment, event.target.value)}
                      className="max-w-[150px] shrink-0 cursor-pointer rounded-full border border-white/10 bg-black/30 px-2.5 py-1 font-khmer text-xs text-white/65 outline-none transition hover:border-white/20"
                    >
                      <option value="" disabled>
                        តួអង្គ
                      </option>
                      {speakers.map((spk) => (
                        <option key={spk.id} value={spk.id}>
                          {spk.label}
                        </option>
                      ))}
                    </select>
                    <span className="whitespace-nowrap text-xs tabular-nums text-white/60">
                      {formatTime(segment.start, true)} – {formatTime(segment.end, true)}
                    </span>
                    {segment.refined ? (
                      <span className="chip chip-jade py-0.5 text-xs">កែសម្រួលរួច</span>
                    ) : (
                      <span className="chip py-0.5 text-xs">សេចក្តីព្រាង</span>
                    )}
                    {segment.non_dialogue && (
                      <span
                        className="chip py-0.5 text-xs"
                        title={segment.dialogue_reason || "non-dialogue"}
                      >
                        មិនមែនសន្ទនា
                      </span>
                    )}
                    {segment.locked && (
                      <span className="chip chip-gold py-0.5 text-xs">
                        <Lock size={10} /> ចាក់សោ
                      </span>
                    )}
                    {segmentFlags.length > 0 && (
                      <span
                        className="chip chip-rose py-0.5 text-xs"
                        title={segmentFlags.map((flag) => flag.reason).join(" · ")}
                      >
                        <Flag size={10} /> {segmentFlags.length}
                      </span>
                    )}
                  </div>

                  <div className="mt-2 line-clamp-1 pr-1 text-xs text-white/60">
                    {segment.text_zh}
                  </div>

                  <div className="mt-2.5" onClick={(event) => event.stopPropagation()}>
                    <AutoTextarea
                      value={segment.text_km_final || segment.text_km_draft}
                      onChange={(value) => onTextChange(segment.id, value)}
                      disabled={segment.locked}
                      minHeight={56}
                      placeholder="អត្ថបទខ្មែរ…"
                      className={cn(
                        "bg-black/25 px-3 py-2.5 text-sm leading-[1.75]",
                        selected && "border-white/15 bg-black/35"
                      )}
                    />
                  </div>

                  <div
                    className="mt-2.5 flex flex-wrap items-center gap-2 pt-0.5"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <AudioButton
                      src={segment.audio_url}
                      compact
                      className="h-8 w-8 shrink-0 rounded-lg p-0"
                      onError={() => undefined}
                    />
                    <button
                      onClick={() => onRegen(segment)}
                      disabled={segment.locked}
                      title="បង្កើតសំឡេងឡើងវិញ"
                      className="btn btn-ghost btn-sm shrink-0 gap-1.5 text-white/45 hover:text-emerald-300 disabled:opacity-30"
                    >
                      <RefreshCw size={13} />
                      <span className="font-khmer">សំឡេង</span>
                    </button>
                    <button
                      onClick={() => onRefine(segment)}
                      disabled={segment.locked}
                      title="កែសម្រួលប្រយោគនេះ"
                      className="btn btn-ghost btn-sm shrink-0 gap-1.5 text-white/45 hover:text-gold-400 disabled:opacity-30"
                    >
                      <Sparkles size={13} />
                      <span className="font-khmer">កែសម្រួល</span>
                    </button>
                    <button
                      onClick={() => onToggleLock(segment)}
                      title={segment.locked ? "ដោះសោ" : "ចាក់សោ"}
                      className={cn(
                        "btn btn-ghost btn-sm shrink-0 gap-1.5",
                        segment.locked ? "text-gold-400" : "text-white/40 hover:text-white/70"
                      )}
                    >
                      {segment.locked ? <Lock size={13} /> : <LockOpen size={13} />}
                      <span className="font-khmer">{segment.locked ? "ដោះសោ" : "ចាក់សោ"}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })}

        {segments.length === 0 && (
          <div className="px-6 py-14 text-center">
            <div className="font-khmer text-sm text-white/60">រកមិនឃើញប្រយោគ</div>
            <div className="mt-1 font-khmer text-xs text-white/60">សូមកែការស្វែងរក ឬតម្រង</div>
          </div>
        )}
      </div>
    </div>
  );
}
