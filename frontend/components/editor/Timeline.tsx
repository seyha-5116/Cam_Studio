"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, ZoomIn, ZoomOut } from "lucide-react";
import { assetUrl } from "@/lib/api";
import type { Segment, Speaker } from "@/lib/types";
import { cn, formatTime } from "@/lib/utils";
import { useToast } from "@/components/ToastProvider";

export function Timeline({
  segments,
  speakers,
  selectedId,
  waveform = [],
  onSelect,
  onSeek,
}: {
  segments: Segment[];
  speakers: Speaker[];
  selectedId: number | null;
  waveform?: number[];
  onSelect: (id: number) => void;
  onSeek?: (time: number) => void;
}) {
  const { toast } = useToast();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [scrollStart, setScrollStart] = useState(0);

  const total = useMemo(() => {
    if (!segments.length) return 1;
    return Math.max(1, ...segments.map((seg) => seg.end));
  }, [segments]);

  const selected = segments.find((seg) => seg.id === selectedId) || null;
  const speakerMap = useMemo(
    () => Object.fromEntries(speakers.map((spk) => [spk.id, spk])),
    [speakers]
  );

  useEffect(() => {
    setPlayhead(selected ? selected.start : 0);
    if (!selected) return;
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track) return;
    const x = (selected.start / total) * track.scrollWidth;
    if (x < viewport.scrollLeft || x > viewport.scrollLeft + viewport.clientWidth) {
      viewport.scrollTo({ left: Math.max(0, x - viewport.clientWidth / 2), behavior: "smooth" });
    }
  }, [selected?.id, total]);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
      audioRef.current = null;
    };
  }, []);

  const stop = () => {
    audioRef.current?.pause();
    audioRef.current = null;
    setPlaying(false);
  };

  const toggle = async () => {
    if (playing) {
      stop();
      return;
    }
    const segment = selected || segments[0];
    if (!segment) return;
    if (!segment.audio_url) {
      toast("info", "ប្រយោគនេះមិនទាន់មានសំឡេង — សូមចុចបង្កើតសំឡេងឡើងវិញ។");
      return;
    }
    if (selected?.id !== segment.id) onSelect(segment.id);
    try {
      const audio = new Audio(assetUrl(segment.audio_url));
      audioRef.current = audio;
      setPlayhead(segment.start);
      audio.ontimeupdate = () => {
        setPlayhead(Math.min(segment.end, segment.start + audio.currentTime));
      };
      audio.onended = () => {
        setPlaying(false);
        setPlayhead(segment.start);
      };
      audio.onerror = () => {
        setPlaying(false);
        toast("error", "មិនអាចលេងសំឡេងនេះបានទេ");
      };
      await audio.play();
      setPlaying(true);
    } catch {
      toast("error", "ការលេងសំឡេងត្រូវបានរារាំងដោយ browser");
    }
  };

  const playheadPercent = Math.max(0, Math.min(100, (playhead / total) * 100));
  const ticks = Array.from({ length: 6 }, (_, i) =>
    Math.min(total, scrollStart + (total / zoom / 5) * i)
  );
  const bars = waveform.length ? waveform : [];

  return (
    <div className="panel p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <button
            onClick={toggle}
            className={cn(
              "grid h-9 w-9 place-items-center rounded-xl border transition-all",
              playing
                ? "border-emerald-400/45 bg-emerald-400/15 text-emerald-300"
                : "border-white/10 bg-white/[0.04] text-white/70 hover:border-emerald-400/35 hover:text-emerald-300"
            )}
            aria-label={playing ? "ផ្អាក" : "លេង"}
          >
            {playing ? <Pause size={15} /> : <Play size={15} className="translate-x-[1px]" />}
          </button>
          <div>
            <div className="font-khmer text-[13px] font-medium text-white/80">បន្ទាត់ពេលវេលា</div>
            <div className="flex items-center gap-2 text-[11.5px] text-white/35">
              <span>{formatTime(total)} សរុប</span>
              <span className="h-1 w-1 rounded-full bg-white/20" />
              <span>{segments.length} ប្រយោគ · {zoom}×</span>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div className="hidden flex-wrap items-center gap-2 sm:flex">
            {speakers.map((speaker) => (
              <span key={speaker.id} className="flex items-center gap-1.5 text-[11.5px] text-white/40">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ background: speaker.color, boxShadow: `0 0 6px ${speaker.color}80` }}
                />
                <span className="font-khmer">{speaker.label}</span>
              </span>
            ))}
          </div>
          <span className="chip text-[11px]">
            {playing ? "កំពុងលេង" : formatTime(playhead)}
          </span>
          <div className="flex items-center gap-1 rounded-xl border border-white/[0.07] bg-black/20 p-1">
            <button
              type="button"
              onClick={() => setZoom((value) => Math.max(1, value - 1))}
              disabled={zoom <= 1}
              aria-label="Zoom timeline out"
              className="grid h-7 w-7 place-items-center rounded-lg text-white/55 transition hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-25"
            >
              <ZoomOut size={13} />
            </button>
            <input
              aria-label="Timeline zoom"
              type="range"
              min="1"
              max="20"
              step="1"
              value={zoom}
              onChange={(event) => setZoom(Number(event.target.value))}
              className="h-1.5 w-20 accent-emerald-300"
            />
            <button
              type="button"
              onClick={() => setZoom((value) => Math.min(20, value + 1))}
              disabled={zoom >= 20}
              aria-label="Zoom timeline in"
              className="grid h-7 w-7 place-items-center rounded-lg text-white/55 transition hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-25"
            >
              <ZoomIn size={13} />
            </button>
            <button
              type="button"
              onClick={() => { setZoom(1); viewportRef.current?.scrollTo({ left: 0, behavior: "smooth" }); }}
              className="rounded-md px-1.5 py-1 text-[9.5px] font-medium text-white/40 transition hover:text-white/75"
              title="បង្ហាញបន្ទាត់ពេលវេលាទាំងមូល"
            >
              ទាំងអស់
            </button>
          </div>
        </div>
      </div>

      <div ref={viewportRef} className="relative mt-4 overflow-x-auto rounded-xl [scrollbar-color:rgba(255,255,255,.22)_transparent] [scrollbar-width:thin]" onScroll={(event) => {
        const target = event.currentTarget;
        setScrollStart(target.scrollWidth ? (target.scrollLeft / target.scrollWidth) * total : 0);
      }}>
        <div
          ref={trackRef}
          className="timeline-track relative h-[104px] min-w-full select-none border border-white/[0.06] bg-black/30"
          style={{ width: `${zoom * 100}%` }}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
            const time = ratio * total;
            setPlayhead(time);
            onSeek?.(time);
          }}
        >
          <div className="pointer-events-none absolute inset-x-0 top-0 h-7 border-b border-white/[0.04]">
            {ticks.map((tick, i) => (
              <span
                key={`${i}-${Math.round(tick)}`}
                className="absolute top-1 text-[10px] tabular-nums text-white/35"
                style={{
                  left: `${(tick / total) * 100}%`,
                  transform: i === 0 ? "translateX(0)" : i === ticks.length - 1 ? "translateX(-100%)" : "translateX(-50%)",
                }}
              >
                {formatTime(tick)}
              </span>
            ))}
          </div>

          {bars.length > 0 && (
            <div className="pointer-events-none absolute inset-x-1 bottom-1 top-7 flex items-end gap-[1px] opacity-30">
              {bars.map((peak, i) => (
                <span
                  key={i}
                  className="flex-1 rounded-sm bg-emerald-300/70"
                  style={{ height: `${Math.max(4, peak * 100)}%` }}
                />
              ))}
            </div>
          )}

          <div className="absolute inset-x-0 bottom-0 top-7">
            {segments.map((segment) => {
              const speaker = speakerMap[segment.speaker_id || ""];
              const color = speaker?.color || "#34d399";
              const left = (segment.start / total) * 100;
              const width = Math.max(0.05, ((segment.end - segment.start) / total) * 100);
              const active = segment.id === selectedId;
              return (
                <button
                  key={segment.id}
                  onClick={(event) => {
                    event.stopPropagation();
                    stop();
                    onSelect(segment.id);
                    onSeek?.(segment.start);
                    setPlayhead(segment.start);
                  }}
                  title={`${segment.idx + 1}. ${speaker?.label || "តួអង្គ"} · ${formatTime(
                    segment.start
                  )}–${formatTime(segment.end)}`}
                  className="timeline-block absolute top-3 overflow-hidden text-left"
                  data-active={active}
                  style={{
                    left: `${left}%`,
                    width: `${width}%`,
                    background: `linear-gradient(180deg, ${color}${active ? "aa" : "66"}, ${color}22)`,
                    borderColor: `${color}${active ? "dd" : "55"}`,
                  }}
                >
                  <span className="flex h-full flex-col justify-center gap-0.5 px-1.5 py-1">
                    <span className="truncate text-[10px] font-semibold text-black/60">
                      {segment.idx + 1}
                      {speaker ? ` · ${speaker.label}` : ""}
                    </span>
                    {width > 3.5 && (
                      <span className="line-clamp-2 font-khmer text-[10.5px] leading-snug text-black/65">
                        {segment.text_km_final || segment.text_km_draft || segment.text_zh}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          <div
            className="pointer-events-none absolute bottom-0 top-6 z-20 w-px bg-white transition-[left] duration-100"
            style={{ left: `${playheadPercent}%`, boxShadow: "0 0 12px rgba(255,255,255,0.8)" }}
          >
            <span className="absolute -left-[3px] -top-0.5 h-[7px] w-[7px] rounded-full bg-white shadow-[0_0_12px_rgba(255,255,255,0.9)]" />
          </div>
        </div>
      </div>
    </div>
  );
}
