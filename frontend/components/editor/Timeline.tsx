"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import {
  AudioLines,
  Captions,
  Film,
  Music,
  Pause,
  Play,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { assetUrl } from "@/lib/api";
import type { Segment, Speaker } from "@/lib/types";
import { cn, formatTime } from "@/lib/utils";
import { useToast } from "@/components/ToastProvider";

export type TimelineTrackId = "dub" | "background" | "captions";

export interface TimelineTrackState {
  dub: boolean;
  background: boolean;
  captions: boolean;
}

export interface TimelineProps {
  segments?: Segment[];
  speakers?: Speaker[];
  selectedId?: number | null;
  waveform?: number[];
  onSelect?: (id: number) => void;
  onSeek?: (time: number) => void;
  /** Playhead time lifted from the video (VideoStage). Falls back to local state when undefined. */
  currentTime?: number;
  /** Total timeline length in seconds. Defaults to the max segment end (0 when empty). */
  duration?: number;
  /** Pixels-per-second scale multiplier (0.5–4). Controlled when provided. */
  zoom?: number;
  onZoomChange?: (z: number) => void;
  /** String-id alias for onSelect; called alongside onSelect when present. */
  onSelectSegment?: (id: string) => void;
  /** String-id alias for selectedId; takes precedence over selectedId when set. */
  selectedSegmentId?: string | null;
  muted?: TimelineTrackState;
  solo?: TimelineTrackState;
  onToggleMute?: (track: TimelineTrackId) => void;
  onToggleSolo?: (track: TimelineTrackId) => void;
}

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 4;
const ZOOM_STEP = 0.25;

const TRACK_STATE_DEFAULT: TimelineTrackState = {
  dub: false,
  background: false,
  captions: false,
};

/** Fixed decorative bar heights (CSS only — not waveform data) used when no waveform is available. */
const DECORATIVE_BARS = [0.45, 0.7, 0.3, 0.85, 0.55, 0.95, 0.4, 0.75, 0.5, 0.65, 0.35, 0.8];

function TrackToggle({
  active,
  onClick,
  label,
  title,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  title: string;
}) {
  return (
    <button
      type="button"
      aria-label={title}
      aria-pressed={active}
      title={title}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={cn(
        "grid h-7 w-7 shrink-0 place-items-center rounded-md text-xs font-bold transition",
        active
          ? "bg-amber-500/20 text-amber-300"
          : "text-white/50 hover:bg-white/[0.06] hover:text-white"
      )}
    >
      {label}
    </button>
  );
}

function TrackHeader({
  icon,
  name,
  heightClass,
  track,
  muted,
  solo,
  onToggleMute,
  onToggleSolo,
}: {
  icon: ReactNode;
  name: string;
  heightClass: string;
  /** Omit for tracks with no audio (V1 Video): no M/S buttons are rendered. */
  track?: TimelineTrackId;
  muted: TimelineTrackState;
  solo: TimelineTrackState;
  onToggleMute?: (track: TimelineTrackId) => void;
  onToggleSolo?: (track: TimelineTrackId) => void;
}) {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1.5 border-b border-white/[0.06] px-2",
        heightClass
      )}
    >
      <span className="shrink-0 text-white/60">{icon}</span>
      <span className="min-w-0 flex-1 truncate text-xs font-semibold text-white/80">
        {name}
      </span>
      {track && (
        <>
          <TrackToggle
            active={muted[track]}
            onClick={() => onToggleMute?.(track)}
            label="M"
            title={`Mute ${name}`}
          />
          <TrackToggle
            active={solo[track]}
            onClick={() => onToggleSolo?.(track)}
            label="S"
            title={`Solo ${name}`}
          />
        </>
      )}
    </div>
  );
}

export function Timeline({
  segments = [],
  speakers = [],
  selectedId = null,
  waveform = [],
  onSelect,
  onSeek,
  currentTime,
  duration: durationProp,
  zoom: zoomProp,
  onZoomChange,
  onSelectSegment,
  selectedSegmentId = null,
  muted: mutedProp,
  solo: soloProp,
  onToggleMute,
  onToggleSolo,
}: TimelineProps) {
  const { toast } = useToast();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const scrubbingRef = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [localPlayhead, setPlayhead] = useState(0);
  const [internalZoom, setInternalZoom] = useState(zoomProp ?? 1);
  const [scrollStart, setScrollStart] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(0);

  const maxEnd = useMemo(
    () => (segments.length ? Math.max(...segments.map((seg) => seg.end)) : 0),
    [segments]
  );
  const displayDuration = durationProp ?? maxEnd;
  const total = Math.max(1, displayDuration, maxEnd);

  // zoom is controlled when the parent passes a zoom prop; otherwise it is
  // internal state (old callers pass neither zoom nor onZoomChange).
  const zoomValue = zoomProp ?? internalZoom;

  const muted: TimelineTrackState = { ...TRACK_STATE_DEFAULT, ...mutedProp };
  const solo: TimelineTrackState = { ...TRACK_STATE_DEFAULT, ...soloProp };
  const anySolo = solo.dub || solo.background || solo.captions;
  // Solo rule: when any track is soloed, every non-soloed track is dimmed.
  const dimDub = muted.dub || (anySolo && !solo.dub);
  const dimBackground = muted.background || (anySolo && !solo.background);
  const dimCaptions = muted.captions || (anySolo && !solo.captions);

  // selectedId (number, base prop) and selectedSegmentId (string alias) are
  // both supported; the string alias wins when it is set.
  const selected = useMemo(() => {
    if (selectedSegmentId != null) {
      return segments.find((seg) => String(seg.id) === selectedSegmentId) || null;
    }
    if (selectedId != null) {
      return segments.find((seg) => seg.id === selectedId) || null;
    }
    return null;
  }, [segments, selectedId, selectedSegmentId]);

  const speakerMap = useMemo(
    () => Object.fromEntries(speakers.map((spk) => [spk.id, spk])),
    [speakers]
  );

  // Measure the scroll viewport so blocks can be positioned in real pixels:
  // pxPerSec = (viewportWidth * zoom) / total, track width = total * pxPerSec.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => setViewportWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pxPerSec = viewportWidth > 0 ? (viewportWidth * zoomValue) / total : 0;
  const contentWidthPx = pxPerSec > 0 ? total * pxPerSec : 0;

  // Position helpers: pixel math once measured, percentage fallback before
  // the first measurement (identical geometry, zoomed coordinate space).
  const leftStyle = (time: number): CSSProperties =>
    pxPerSec > 0 ? { left: time * pxPerSec } : { left: `${(time / total) * 100}%` };
  const blockStyle = (seg: Segment): CSSProperties =>
    pxPerSec > 0
      ? {
          left: seg.start * pxPerSec,
          width: Math.max(2, (seg.end - seg.start) * pxPerSec),
        }
      : {
          left: `${(seg.start / total) * 100}%`,
          width: `${Math.max(0.05, ((seg.end - seg.start) / total) * 100)}%`,
        };

  const applyZoom = (z: number) => {
    const clamped = Math.max(
      ZOOM_MIN,
      Math.min(ZOOM_MAX, Math.round(z / ZOOM_STEP) * ZOOM_STEP)
    );
    setInternalZoom(clamped);
    onZoomChange?.(clamped);
  };

  useEffect(() => {
    setPlayhead(selected ? selected.start : 0);
    if (!selected) return;
    const viewport = viewportRef.current;
    if (!viewport || pxPerSec <= 0) return;
    const x = selected.start * pxPerSec;
    if (x < viewport.scrollLeft || x > viewport.scrollLeft + viewport.clientWidth) {
      viewport.scrollTo({ left: Math.max(0, x - viewport.clientWidth / 2), behavior: "smooth" });
    }
  }, [selected?.id, total, pxPerSec]);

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
    if (selected?.id !== segment.id) onSelect?.(segment.id);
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

  const playhead = currentTime ?? localPlayhead;
  const playheadPercent = Math.max(0, Math.min(100, (playhead / total) * 100));
  // Ticks span the visible window [scrollStart, scrollStart + total/zoom]
  // and are positioned in the zoomed track's coordinate space: a tick at
  // time t sits at t * pxPerSec px from the content's left edge (or
  // (t / total) * 100% before the viewport is measured — same geometry).
  const ticks = useMemo(() => {
    const visibleDuration = total / zoomValue;
    const visibleEnd = Math.min(total, scrollStart + visibleDuration);
    return Array.from({ length: 6 }, (_, i) =>
      scrollStart + ((visibleEnd - scrollStart) / 5) * i
    );
  }, [scrollStart, total, zoomValue]);
  // Downsample the waveform to at most ~400 bars (averaged buckets).
  const bars = useMemo(() => {
    const source = waveform.length ? waveform : [];
    if (source.length <= 400) return source;
    const bucket = source.length / 400;
    return Array.from({ length: 400 }, (_, i) => {
      const start = Math.floor(i * bucket);
      const end = Math.max(start + 1, Math.floor((i + 1) * bucket));
      let sum = 0;
      for (let j = start; j < end; j++) sum += source[j];
      return sum / (end - start);
    });
  }, [waveform]);

  // Slice of the (downsampled) global waveform that falls inside a segment.
  // The global waveform is sampled across the whole timeline, so a segment's
  // slice is bars[floor(start/total*N) .. ceil(end/total*N)].
  const barsForSegment = (seg: Segment): number[] => {
    if (!bars.length) return [];
    const startIdx = Math.floor((seg.start / total) * bars.length);
    const endIdx = Math.max(startIdx + 1, Math.ceil((seg.end / total) * bars.length));
    return bars.slice(startIdx, Math.min(bars.length, endIdx));
  };

  const seekFromClientX = (clientX: number) => {
    const el = contentRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    let time: number;
    if (pxPerSec > 0) {
      time = (clientX - rect.left) / pxPerSec;
    } else {
      time = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * total;
    }
    time = Math.max(0, Math.min(total, time));
    setPlayhead(time);
    onSeek?.(time);
  };

  const handleSelectSegment = (segment: Segment) => {
    stop();
    onSelect?.(segment.id);
    onSelectSegment?.(String(segment.id));
    onSeek?.(segment.start);
    setPlayhead(segment.start);
  };

  const speakerColor = (seg: Segment) => speakerMap[seg.speaker_id || ""]?.color || "#34d399";
  const speakerLabel = (seg: Segment) => speakerMap[seg.speaker_id || ""]?.label;

  const rowSeekProps = {
    onClick: (event: React.MouseEvent<HTMLDivElement>) => {
      seekFromClientX(event.clientX);
    },
  };

  return (
    <div className="panel flex h-full w-full flex-col overflow-hidden">
      {/* Header row */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-white/[0.06] px-3">
        <div className="flex min-w-0 items-center gap-2">
          <button
            onClick={toggle}
            className={cn(
              "grid h-7 w-7 shrink-0 place-items-center rounded-lg border transition-all",
              playing
                ? "border-emerald-400/45 bg-emerald-400/15 text-emerald-300"
                : "border-white/10 bg-white/[0.04] text-white/70 hover:border-emerald-400/35 hover:text-emerald-300"
            )}
            aria-label={playing ? "ផ្អាក" : "លេង"}
            title={playing ? "ផ្អាកសំឡេងប្រយោគ" : "លេងសំឡេងប្រយោគ"}
          >
            {playing ? <Pause size={14} /> : <Play size={14} className="translate-x-[1px]" />}
          </button>
          <h2 className="shrink-0 font-khmer text-sm font-semibold tracking-wide text-white/80">
            Timeline
          </h2>
          <span className="truncate text-xs tabular-nums text-white/60">
            {formatTime(playhead)} / {formatTime(displayDuration)}
          </span>
          <span className="hidden text-xs text-white/60">
            {segments.length} ប្រយោគ
          </span>
          <div className="hidden flex-wrap items-center gap-2 lg:flex">
            {speakers.map((speaker) => (
              <span key={speaker.id} className="flex items-center gap-1.5 text-xs text-white/60">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ background: speaker.color, boxShadow: `0 0 6px ${speaker.color}80` }}
                />
                <span className="font-khmer">{speaker.label}</span>
              </span>
            ))}
          </div>
        </div>
        <div
          className="flex shrink-0 items-center gap-1 rounded-xl border border-white/[0.07] bg-black/20 p-1"
          role="group"
          aria-label="Timeline zoom"
        >
          <button
            type="button"
            onClick={() => applyZoom(zoomValue - ZOOM_STEP)}
            disabled={zoomValue <= ZOOM_MIN}
            aria-label="Zoom timeline out"
            title="Zoom timeline out"
            className="grid h-7 w-7 place-items-center rounded-lg text-white/60 transition hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-25"
          >
            <ZoomOut size={13} />
          </button>
          <input
            aria-label="Timeline zoom"
            type="range"
            min={ZOOM_MIN}
            max={ZOOM_MAX}
            step={ZOOM_STEP}
            value={zoomValue}
            onChange={(event) => applyZoom(Number(event.target.value))}
            className="h-1.5 w-20 accent-emerald-300"
          />
          <button
            type="button"
            onClick={() => applyZoom(zoomValue + ZOOM_STEP)}
            disabled={zoomValue >= ZOOM_MAX}
            aria-label="Zoom timeline in"
            title="Zoom timeline in"
            className="grid h-7 w-7 place-items-center rounded-lg text-white/60 transition hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-25"
          >
            <ZoomIn size={13} />
          </button>
          <span className="w-11 text-right text-xs tabular-nums text-white/60">
            {Math.round(zoomValue * 100)}%
          </span>
          <button
            type="button"
            onClick={() => {
              applyZoom(1);
              viewportRef.current?.scrollTo({ left: 0, behavior: "smooth" });
            }}
            className="rounded-md px-2 py-1.5 text-xs font-medium text-white/60 transition hover:text-white/75"
            title="បង្ហាញបន្ទាត់ពេលវេលាទាំងមូល"
          >
            ទាំងអស់
          </button>
        </div>
      </div>

      {/* Body: track headers + scrollable tracks */}
      <div className="flex min-h-0 flex-1">
        {/* Left track-header column (fixed, never scrolls horizontally) */}
        <div className="flex w-40 shrink-0 flex-col border-r border-white/[0.06]">
          <div className="h-7 shrink-0 border-b border-white/[0.06]" aria-hidden />
          <TrackHeader
            icon={<Film size={14} />}
            name="V1 Video"
            heightClass="h-14"
            muted={muted}
            solo={solo}
            onToggleMute={onToggleMute}
            onToggleSolo={onToggleSolo}
          />
          <TrackHeader
            icon={<AudioLines size={14} />}
            name="A1 Dub"
            heightClass="h-14"
            track="dub"
            muted={muted}
            solo={solo}
            onToggleMute={onToggleMute}
            onToggleSolo={onToggleSolo}
          />
          <TrackHeader
            icon={<Music size={14} />}
            name="A2 Background"
            heightClass="h-12"
            track="background"
            muted={muted}
            solo={solo}
            onToggleMute={onToggleMute}
            onToggleSolo={onToggleSolo}
          />
          <TrackHeader
            icon={<Captions size={14} />}
            name="C1 Captions"
            heightClass="h-12"
            track="captions"
            muted={muted}
            solo={solo}
            onToggleMute={onToggleMute}
            onToggleSolo={onToggleSolo}
          />
        </div>

        {/* Right scrollable area: ruler + tracks share one horizontal scroll */}
        <div
          ref={viewportRef}
          className="relative min-w-0 flex-1 overflow-auto bg-black/20 [scrollbar-color:rgba(255,255,255,.22)_transparent] [scrollbar-width:thin]"
          onScroll={(event) => {
            const target = event.currentTarget;
            setScrollStart(target.scrollWidth ? (target.scrollLeft / target.scrollWidth) * total : 0);
          }}
        >
          <div
            ref={contentRef}
            className="relative select-none"
            style={contentWidthPx > 0 ? { width: contentWidthPx, minWidth: "100%" } : { width: `${zoomValue * 100}%`, minWidth: "100%" }}
          >
            {/* Ruler — click/drag to scrub */}
            <div
              className="relative h-7 cursor-pointer border-b border-white/[0.06]"
              role="slider"
              aria-label="Timeline ruler — click or drag to seek"
              aria-valuemin={0}
              aria-valuemax={Math.round(total)}
              aria-valuenow={Math.round(playhead)}
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                scrubbingRef.current = true;
                seekFromClientX(event.clientX);
              }}
              onPointerMove={(event) => {
                if (scrubbingRef.current) seekFromClientX(event.clientX);
              }}
              onPointerUp={() => {
                scrubbingRef.current = false;
              }}
              onPointerCancel={() => {
                scrubbingRef.current = false;
              }}
            >
              {ticks.map((tick, i) => (
                <span
                  key={`${i}-${Math.round(tick)}`}
                  className="absolute top-1 text-xs tabular-nums text-white/60"
                  style={{
                    ...leftStyle(tick),
                    transform:
                      i === 0
                        ? "translateX(0)"
                        : i === ticks.length - 1
                          ? "translateX(-100%)"
                          : "translateX(-50%)",
                  }}
                >
                  {formatTime(tick)}
                </span>
              ))}
            </div>

            {/* V1 Video */}
            <div className="relative h-14 border-b border-white/[0.06]" {...rowSeekProps}>
              {segments.map((segment) => {
                const color = speakerColor(segment);
                const active = selected?.id === segment.id;
                return (
                  <button
                    key={segment.id}
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      handleSelectSegment(segment);
                    }}
                    title={`${segment.idx + 1}. ${speakerLabel(segment) || "តួអង្គ"} · ${formatTime(
                      segment.start
                    )}–${formatTime(segment.end)}`}
                    className="timeline-block absolute top-1.5 bottom-1.5 overflow-hidden text-left"
                    data-active={active}
                    style={{
                      ...blockStyle(segment),
                      background: `linear-gradient(180deg, ${color}${active ? "aa" : "66"}, ${color}22)`,
                      borderColor: `${color}${active ? "dd" : "55"}`,
                      boxShadow: active ? "0 0 0 2px rgba(251,191,36,0.9)" : undefined,
                    }}
                  >
                    <span className="flex h-full flex-col justify-center gap-0.5 px-1.5 py-1">
                      <span className="truncate text-xs font-semibold text-black/70">
                        {segment.idx + 1}
                        {speakerLabel(segment) ? ` · ${speakerLabel(segment)}` : ""}
                      </span>
                      <span className="line-clamp-2 font-khmer text-xs leading-snug text-black/75">
                        {segment.text_km_final || segment.text_km_draft || segment.text_zh}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>

            {/* A1 Dub */}
            <div className="relative h-14 border-b border-white/[0.06]" {...rowSeekProps}>
              {segments.map((segment) => {
                const active = selected?.id === segment.id;
                const segBars = barsForSegment(segment);
                return (
                  <button
                    key={segment.id}
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      handleSelectSegment(segment);
                    }}
                    title={`${segment.idx + 1}. Dub · ${formatTime(segment.start)}–${formatTime(
                      segment.end
                    )}`}
                    className={cn(
                      "absolute top-1.5 bottom-1.5 overflow-hidden border border-emerald-400/30 bg-emerald-400/15 text-left",
                      dimDub && "opacity-40",
                      active && "ring-2 ring-amber-300"
                    )}
                    style={blockStyle(segment)}
                  >
                    <span className="flex h-full flex-col px-1 pt-0.5">
                      <span className="truncate text-xs font-semibold text-emerald-100/80">
                        {segment.idx + 1}
                      </span>
                      <span
                        className="flex min-h-0 flex-1 items-end gap-[1px] pb-1"
                        aria-hidden
                      >
                        {segBars.length > 0
                          ? segBars.map((peak, i) => (
                              <span
                                key={i}
                                className="flex-1 rounded-sm bg-emerald-300/70"
                                style={{ height: `${Math.max(8, peak * 100)}%` }}
                              />
                            ))
                          : DECORATIVE_BARS.map((h, i) => (
                              <span
                                key={i}
                                className="flex-1 rounded-sm bg-emerald-300/25"
                                style={{ height: `${h * 100}%` }}
                              />
                            ))}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>

            {/* A2 Background — one continuous block, 0…duration */}
            <div className="relative h-12 border-b border-white/[0.06]" {...rowSeekProps}>
              <div
                className={cn(
                  "absolute top-1.5 bottom-1.5 flex items-center gap-1.5 overflow-hidden rounded-md border border-sky-400/30 bg-sky-400/10 px-2",
                  dimBackground && "opacity-40"
                )}
                style={
                  pxPerSec > 0
                    ? {
                        left: 0,
                        width:
                          displayDuration > 0
                            ? Math.max(2, displayDuration * pxPerSec)
                            : contentWidthPx,
                      }
                    : { left: 0, width: "100%" }
                }
              >
                <Music size={13} className="shrink-0 text-sky-300/80" />
                <span className="truncate text-xs font-medium text-sky-100/80">
                  Background audio
                </span>
              </div>
            </div>

            {/* C1 Captions */}
            <div className="relative h-12 border-b border-white/[0.06]" {...rowSeekProps}>
              {segments.map((segment) => {
                const active = selected?.id === segment.id;
                return (
                  <button
                    key={segment.id}
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      handleSelectSegment(segment);
                    }}
                    title={`${segment.idx + 1}. · ${formatTime(segment.start)}–${formatTime(
                      segment.end
                    )}`}
                    className={cn(
                      "absolute top-1.5 bottom-1.5 overflow-hidden border border-violet-400/30 bg-violet-400/10 text-left",
                      dimCaptions && "opacity-40",
                      active && "ring-2 ring-amber-300"
                    )}
                    style={blockStyle(segment)}
                  >
                    <span className="flex h-full items-center px-1.5">
                      <span className="truncate font-khmer text-xs leading-snug text-violet-100/85">
                        {segment.text_km_final || segment.text_km_draft || segment.text_zh}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Playhead — one line spanning ruler + all tracks */}
            <div
              className="pointer-events-none absolute bottom-0 top-0 z-30 w-0.5 bg-red-500"
              style={
                pxPerSec > 0
                  ? { left: playhead * pxPerSec, boxShadow: "0 0 12px rgba(239,68,68,0.8)" }
                  : { left: `${playheadPercent}%`, boxShadow: "0 0 12px rgba(239,68,68,0.8)" }
              }
            >
              <span className="absolute -left-[4px] top-0 h-[9px] w-[9px] rounded-full bg-red-500 shadow-[0_0_12px_rgba(239,68,68,0.9)]" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
