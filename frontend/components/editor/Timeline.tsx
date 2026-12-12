"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import {
  AlertTriangle,
  AudioLines,
  Captions,
  Eye,
  EyeOff,
  Film,
  Music,
  Pause,
  Play,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { assetUrl } from "@/lib/api";
import type { Segment, Speaker } from "@/lib/types";
import type { TimelineView } from "./TimelineOverview";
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
  /** Pixels-per-second scale multiplier (0.5–4). Fully controlled (Phase 7):
   *  the page zoom state is the single source of truth — there is no
   *  internal zoom state in this component. Defaults to 1. */
  zoom?: number;
  onZoomChange?: (z: number) => void;
  /** Visible-window reports (Phase 7): called when the scroll viewport
   *  moves, resizes, or the zoom/total changes, so the overview strip can
   *  draw the visible window. Reports are quantized to 0.5% steps, so a
   *  scroll does not re-render the page on every pixel. */
  onViewportChange?: (view: TimelineView) => void;
  /** Scroll request from the overview strip (Phase 7): when `nonce`
   *  changes, the viewport jumps so its left edge is `px` (no smooth
   *  scrolling — the overview drag needs the viewport to follow the
   *  pointer immediately). */
  scrollTo?: { px: number; nonce: number } | null;
  /** String-id alias for onSelect; called alongside onSelect when present. */
  onSelectSegment?: (id: string) => void;
  /** String-id alias for selectedId; takes precedence over selectedId when set. */
  selectedSegmentId?: string | null;
  muted?: TimelineTrackState;
  solo?: TimelineTrackState;
  onToggleMute?: (track: TimelineTrackId) => void;
  onToggleSolo?: (track: TimelineTrackId) => void;
  /** Reference layout: hide the internal header (page toolbar owns it),
   *  render V/A/S/A2/FX tracks with eye toggles. */
  reference?: boolean;
  flaggedIds?: ReadonlySet<number>;
  fxEnabled?: boolean;
  fxLabel?: string;
  follow?: boolean;
  snap?: boolean;
  syncPreview?: boolean;
}

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 4;
const ZOOM_STEP = 0.25;

const TRACK_STATE_DEFAULT: TimelineTrackState = {
  dub: false,
  background: false,
  captions: false,
};

// F26: the old DECORATIVE_BARS rendered fake waveform bars in the A1 Dub
// track, identical in look to real bars, whenever no waveform existed.
// They are removed: with no waveform the track renders flat/empty with a
// "no waveform" hint, so fake audio is never presented as real data.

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
  code,
  name,
  heightClass,
  track,
  muted,
  solo,
  onToggleMute,
  onToggleSolo,
  visible = true,
  onToggleVisible,
}: {
  icon: ReactNode;
  code?: string;
  name: string;
  heightClass: string;
  /** Omit for tracks with no audio (V Video / FX): no M/S buttons. */
  track?: TimelineTrackId;
  muted: TimelineTrackState;
  solo: TimelineTrackState;
  onToggleMute?: (track: TimelineTrackId) => void;
  onToggleSolo?: (track: TimelineTrackId) => void;
  visible?: boolean;
  onToggleVisible?: () => void;
}) {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1.5 border-b border-white/[0.06] px-2",
        heightClass,
        !visible && "opacity-55"
      )}
    >
      {code ? (
        <span className="grid h-6 w-7 shrink-0 place-items-center rounded bg-white/[0.06] text-xs font-extrabold text-white/80">
          {code}
        </span>
      ) : (
        <span className="shrink-0 text-white/60">{icon}</span>
      )}
      <span className="min-w-0 flex-1 truncate font-khmer text-xs font-semibold leading-snug text-white/80" title={name}>
        {name}
      </span>
      {onToggleVisible && (
        <button
          type="button"
          aria-label={`${visible ? "លាក់" : "បង្ហាញ"} ${name}`}
          aria-pressed={visible}
          title={`${visible ? "លាក់" : "បង្ហាញ"} ${name} (track visibility)`}
          onClick={(event) => {
            event.stopPropagation();
            onToggleVisible();
          }}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-white/55 transition hover:bg-white/[0.06] hover:text-white"
        >
          {visible ? <Eye size={14} /> : <EyeOff size={14} />}
        </button>
      )}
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
  onViewportChange,
  scrollTo,
  onSelectSegment,
  selectedSegmentId = null,
  muted: mutedProp,
  solo: soloProp,
  onToggleMute,
  onToggleSolo,
  reference = false,
  flaggedIds,
  fxEnabled = false,
  fxLabel = "ស្រទាប់លើ",
  follow = true,
  snap = false,
  syncPreview = true,
}: TimelineProps) {
  const { toast } = useToast();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const scrubbingRef = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [localPlayhead, setPlayhead] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [legendOpen, setLegendOpen] = useState(false);
  const [trackVisible, setTrackVisible] = useState({ video: true, fx: true });

  // Close the speaker-legend popover on Escape.
  useEffect(() => {
    if (!legendOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLegendOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [legendOpen]);

  const maxEnd = useMemo(
    () => (segments.length ? Math.max(...segments.map((seg) => seg.end)) : 0),
    [segments]
  );
  const displayDuration = durationProp ?? maxEnd;
  const total = Math.max(1, displayDuration, maxEnd);

  // Phase 7 — zoom is fully controlled: the page zoom state is the single
  // source of truth (the action-bar slider and this header's zoom buttons
  // both read and write it through onZoomChange). There is no internal
  // zoom state: the old `internalZoom` (initialized once from the prop and
  // written by every zoom click, yet never read while controlled) is gone.
  // Callers that pass no zoom prop get 1x.
  const zoomValue = zoomProp ?? 1;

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

  // ── Overview viewport reports (Phase 7) ──────────────────────────────
  // The overview strip (a sibling in the dock) draws the visible window
  // from these reports. Reports are quantized: the strip positions the
  // window in whole percents, so a report goes out only when the window's
  // left or width moved by >= 0.5% — a scroll must not re-render the
  // page (and this 2,300-block Timeline) on every pixel.
  const lastViewportReportRef = useRef<{ leftPct: number; widthPct: number } | null>(null);
  const scrollReportQueuedRef = useRef(false);
  const reportViewport = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport || !onViewportChange || pxPerSec <= 0) return;
    const contentWidth = total * pxPerSec;
    if (contentWidth <= 0) return;
    const leftPct = (viewport.scrollLeft / contentWidth) * 100;
    const widthPct = (viewport.clientWidth / contentWidth) * 100;
    const last = lastViewportReportRef.current;
    if (
      last &&
      Math.abs(last.leftPct - leftPct) < 0.5 &&
      Math.abs(last.widthPct - widthPct) < 0.5
    ) {
      return;
    }
    lastViewportReportRef.current = { leftPct, widthPct };
    onViewportChange({
      scrollLeft: viewport.scrollLeft,
      clientWidth: viewport.clientWidth,
      contentWidth,
    });
  }, [onViewportChange, pxPerSec, total]);

  // Report on resize / zoom / duration change (the window moves even
  // without a scroll) and after the first measurement.
  useEffect(() => {
    reportViewport();
  }, [reportViewport, viewportWidth]);

  // Scroll the viewport when the overview strip asks (its window drag):
  // jump straight to the requested left edge — no smooth scrolling, the
  // viewport must follow the pointer. The scroll event below then
  // reports the new window back to the page.
  useEffect(() => {
    if (!scrollTo) return;
    const viewport = viewportRef.current;
    if (viewport) viewport.scrollLeft = scrollTo.px;
  }, [scrollTo]);

  // Position helpers: pixel math once measured, percentage fallback before
  // the first measurement (identical geometry, zoomed coordinate space).
  const leftStyle = (time: number): CSSProperties =>
    pxPerSec > 0 ? { left: time * pxPerSec } : { left: `${(time / total) * 100}%` };
  const blockStyle = (seg: Segment): CSSProperties =>
    pxPerSec > 0
      ? {
          left: seg.start * pxPerSec,
          // No minimum width: a 2px floor makes neighbouring micro-blocks
          // overlap into a solid strip at dense zooms.
          width: Math.max(0, (seg.end - seg.start) * pxPerSec),
        }
      : {
          left: `${(seg.start / total) * 100}%`,
          width: `${Math.max(0, ((seg.end - seg.start) / total) * 100)}%`,
        };

  // Width of a segment block in real pixels (0 before the first measurement).
  // Used to decide how much text a block may show — narrow blocks show
  // colour only, so labels can never cram together or overflow.
  const blockWidthPx = (seg: Segment): number => {
    if (pxPerSec > 0) return (seg.end - seg.start) * pxPerSec;
    return ((seg.end - seg.start) / total) * (viewportWidth || 900);
  };

  const applyZoom = (z: number) => {
    const clamped = Math.max(
      ZOOM_MIN,
      Math.min(ZOOM_MAX, Math.round(z / ZOOM_STEP) * ZOOM_STEP)
    );
    // The clamped value goes to the page (the single source of truth) and
    // comes back as the zoom prop — this component keeps no copy of it.
    onZoomChange?.(clamped);
  };

  useEffect(() => {
    setPlayhead(selected ? selected.start : 0);
    if (!selected || !follow) return;
    const viewport = viewportRef.current;
    if (!viewport || pxPerSec <= 0) return;
    const x = selected.start * pxPerSec;
    if (x < viewport.scrollLeft || x > viewport.scrollLeft + viewport.clientWidth) {
      viewport.scrollTo({ left: Math.max(0, x - viewport.clientWidth / 2), behavior: "smooth" });
    }
  }, [selected?.id, total, pxPerSec, follow]);

  // Follow: while playing, keep the playhead inside the viewport.
  useEffect(() => {
    if (!follow || currentTime == null || pxPerSec <= 0) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const x = currentTime * pxPerSec;
    if (x < viewport.scrollLeft || x > viewport.scrollLeft + viewport.clientWidth) {
      viewport.scrollLeft = Math.max(0, x - viewport.clientWidth / 3);
    }
  }, [currentTime, follow, pxPerSec]);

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
  // Ruler ticks: pick a "nice" time step so neighbouring labels stay at
  // least 72px apart even after the first/last labels shift for edge
  // alignment. 96px of tick spacing leaves that margin at every zoom.
  // Ticks span the whole timeline; off-screen ones are clipped by the
  // scroll viewport, and each carries its own tick mark.
  const MIN_TICK_GAP_PX = 96;
  const NICE_TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const rulerStep = useMemo(() => {
    if (pxPerSec <= 0) return 300;
    const minStepSec = MIN_TICK_GAP_PX / pxPerSec;
    return NICE_TICK_STEPS.find((step) => step >= minStepSec) ?? 3600;
  }, [pxPerSec]);
  const ticks = useMemo(() => {
    const out: number[] = [];
    for (let t = 0; t <= total; t += rulerStep) out.push(t);
    if (out[out.length - 1] !== total) {
      const last = out[out.length - 1];
      // The end label uses right-alignment, so a short final interval can put
      // it on top of the previous label. Drop that neighbour and keep the
      // end label a full (≥72px) step away at every zoom level.
      if (last !== undefined && (total - last) * pxPerSec < MIN_TICK_GAP_PX) out.pop();
      out.push(total);
    }
    return out;
  }, [total, rulerStep, pxPerSec]);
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
  // F26: whether any real waveform data exists at all. When false, the A
  // track renders flat/labelled — never decorative bars.
  const hasWaveform = bars.length > 0;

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
    if (snap && segments.length) {
      // Snap to the nearest segment boundary within half a second.
      let nearest = time;
      let best = 0.5;
      for (const segment of segments) {
        for (const boundary of [segment.start, segment.end]) {
          const distance = Math.abs(boundary - time);
          if (distance < best) {
            best = distance;
            nearest = boundary;
          }
        }
      }
      time = nearest;
    }
    setPlayhead(time);
    onSeek?.(time);
  };

  // Phase 9 — stable identity: the memoized track blocks below take this
  // as a dep, so it must not be a fresh closure on every render. `stop`
  // only touches a ref + setState, so the captured version stays correct.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const handleSelectSegment = useCallback((segment: Segment) => {
    stop();
    onSelect?.(segment.id);
    onSelectSegment?.(String(segment.id));
    if (syncPreview) onSeek?.(segment.start);
    setPlayhead(segment.start);
  }, [onSelect, onSelectSegment, onSeek, syncPreview]);

  const speakerColor = (seg: Segment) => speakerMap[seg.speaker_id || ""]?.color || "#34d399";
  const speakerLabel = (seg: Segment) => speakerMap[seg.speaker_id || ""]?.label;

  // ── Phase 9: memoized track blocks ─────────────────────────────
  // The three tracks mount 3 × segments.length buttons (6,900 at
  // 2,300 lines). Rebuilding them on every render — the page
  // re-renders up to 10×/s while the video plays — cost a measured
  // median 53.6 ms per playhead tick (p95 123.8 ms). The blocks only
  // depend on the values in the dep lists, so they are memoized: a
  // playhead tick now only moves the playhead line + header time.
  // A segment edit still rebuilds them (segments identity changes).
  // Dep lists name values, not the helper closures (speakerColor /
  // blockStyle only reads those values), so a cached
  // block is correct exactly when the values are unchanged.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  // V1 Video track — one button per segment.
  const videoBlocks = useMemo(
    () =>
      segments.map((segment) => {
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
              background: `${color}${active ? "aa" : "55"}`,
              borderColor: `${color}${active ? "dd" : "55"}`,
              boxShadow: active ? "0 0 0 2px rgba(251,191,36,0.9)" : undefined,
            }}
          >
            {(() => {
              const w = blockWidthPx(segment);
              // Narrow blocks show colour only — text at this density
              // would cram and overlap; details stay in the tooltip.
              if (w < 26) return null;
              return (
                <span className="flex h-full min-w-0 flex-col justify-center gap-0.5 px-1.5 py-1">
                  <span className="min-w-0 truncate text-xs font-semibold text-black/70">
                    {segment.idx + 1}
                    {w >= 64 && speakerLabel(segment) ? ` · ${speakerLabel(segment)}` : ""}
                  </span>
                  {w >= 120 && (
                    <span className="line-clamp-2 min-w-0 font-khmer text-xs leading-snug text-black/75">
                      {segment.text_km_final || segment.text_km_draft || segment.text_zh}
                    </span>
                  )}
                </span>
              );
            })()}
          </button>
        );
      }),
    [
      segments,
      selected?.id,
      pxPerSec,
      total,
      speakerMap,
      handleSelectSegment,
    ],
  );
  // A2 Dubbed TTS track — one block per segment. Ready voice is teal;
  // a dialogue line with no voice is an amber outline, never hidden.
  const dubBlocks = useMemo(
    () =>
      segments.map((segment) => {
        const active = selected?.id === segment.id;
        const ready = Boolean(segment.audio_url) || segment.tts_status === "ready";
        const missing = !segment.non_dialogue && !ready;
        return (
          <button
            key={segment.id}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              handleSelectSegment(segment);
            }}
            title={`${segment.idx + 1}. ${ready ? "សំឡេងខ្មែររួចរាល់" : "មិនទាន់មានសំឡេង"} · ${formatTime(segment.start)}–${formatTime(segment.end)}`}
            className={cn(
              "absolute top-1.5 bottom-1.5 overflow-hidden border text-left",
              ready
                ? "border-teal-300/40 bg-teal-300/20"
                : missing
                  ? "border-amber-400/60 bg-amber-400/10"
                  : "border-white/10 bg-white/[0.03]",
              dimDub && "opacity-40",
              active && "ring-2 ring-amber-300"
            )}
            style={blockStyle(segment)}
          >
            {blockWidthPx(segment) >= 34 && (
              <span className="flex h-full min-w-0 items-center gap-1 px-1.5">
                <span className={cn("min-w-0 truncate text-xs font-semibold", ready ? "text-teal-100/90" : "text-amber-200/90")}>
                  {segment.idx + 1}
                </span>
                {missing && blockWidthPx(segment) >= 72 && (
                  <span className="min-w-0 truncate font-khmer text-xs text-amber-200/80">ខ្វះសំឡេង</span>
                )}
              </span>
            )}
          </button>
        );
      }),
    [
      segments,
      selected?.id,
      pxPerSec,
      total,
      dimDub,
      handleSelectSegment,
    ],
  );
  // S Subtitles track — one button per segment, amber warning marker
  // for flagged/problem lines (same flagged set as the monitor).
  const captionBlocks = useMemo(
    () =>
      segments.map((segment) => {
        const active = selected?.id === segment.id;
        const flagged = Boolean(flaggedIds?.has(segment.id));
        return (
          <button
            key={segment.id}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              handleSelectSegment(segment);
            }}
            title={`${segment.idx + 1}. · ${formatTime(segment.start)}–${formatTime(segment.end)}${flagged ? " · ត្រូវពិនិត្យ" : ""}`}
            className={cn(
              "absolute top-1.5 bottom-1.5 overflow-hidden border text-left",
              flagged
                ? "border-amber-400/70 bg-amber-400/15"
                : "border-violet-400/30 bg-violet-400/10",
              dimCaptions && "opacity-40",
              active && "ring-2 ring-amber-300"
            )}
            style={blockStyle(segment)}
          >
            {flagged && (
              <span className="absolute right-0.5 top-0.5 text-amber-300" aria-hidden="true">
                <AlertTriangle size={12} />
              </span>
            )}
            {blockWidthPx(segment) >= 64 && (
              <span className="flex h-full min-w-0 items-center px-1.5">
                <span className="min-w-0 truncate font-khmer text-xs leading-snug text-violet-100/85">
                  {segment.text_km_final || segment.text_km_draft || segment.text_zh}
                </span>
              </span>
            )}
          </button>
        );
      }),
    [
      segments,
      selected?.id,
      pxPerSec,
      total,
      dimCaptions,
      flaggedIds,
      handleSelectSegment,
    ],
  );
  const rowSeekProps = {
    onClick: (event: React.MouseEvent<HTMLDivElement>) => {
      seekFromClientX(event.clientX);
    },
  };

  return (
    <div className="panel timeline-panel relative flex h-full w-full flex-col overflow-hidden">
      {/* Header row — overflow-hidden so nothing inside it can ever spill
          onto the ruler below (the old wrapping speaker legend did).
          Reference layout hides it: the page toolbar owns play/zoom. */}
      {!reference && (
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 overflow-hidden border-b border-white/[0.06] px-3">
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
          <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-white/60">
            {formatTime(playhead)} / {formatTime(displayDuration)}
          </span>
          <span className="hidden text-xs text-white/60 xl:inline">
            {segments.length} ប្រយោគ
          </span>
          {/* Speaker legend — one compact chip that opens a scrollable
              popover. The old inline legend wrapped 44 speakers into two
              rows inside this fixed 40px header, spilled over the ruler,
              collided with the time labels and covered the playhead time. */}
          {speakers.length > 0 && (
            <button
              type="button"
              onClick={() => setLegendOpen((value) => !value)}
              aria-expanded={legendOpen}
              aria-label="បង្ហាញតួអង្គទាំងអស់"
              title="តួអង្គទាំងអស់"
              className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-xs text-white/70 transition hover:border-white/20 hover:text-white"
            >
              <span className="flex -space-x-1" aria-hidden>
                {speakers.slice(0, 3).map((speaker) => (
                  <span
                    key={speaker.id}
                    className="h-2.5 w-2.5 rounded-full border border-black/40"
                    style={{ background: speaker.color }}
                  />
                ))}
              </span>
              <span className="font-khmer">{speakers.length} តួអង្គ</span>
            </button>
          )}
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
          <span className="hidden w-11 text-right text-xs tabular-nums text-white/60 lg:block">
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
      )}

      {/* Speaker-legend popover (sibling of the header, so the header's
          overflow-hidden can never clip it). It starts below the ruler and
          scrolls internally, so all speakers stay inside the timeline
          section without ever covering the time labels. */}
      {legendOpen && (
        <>
          <button
            aria-hidden
            tabIndex={-1}
            onClick={() => setLegendOpen(false)}
            className="fixed inset-0 z-30 cursor-default bg-transparent"
          />
          <div className={cn("absolute left-3", reference ? "top-9" : "top-[68px]", "z-40 max-h-[10.5rem] w-80 max-w-[calc(100%-1.5rem)] overflow-y-auto rounded-xl border border-white/10 bg-[#0c1116] p-2 shadow-2xl [scrollbar-width:thin]")}>
            <div className="mb-1 px-1.5 py-1 text-xs text-white/60">
              {speakers.length} តួអង្គ · ពណ៌តាមតួអង្គ
            </div>
            <div className="grid grid-cols-2 gap-1">
              {speakers.map((speaker) => (
                <span
                  key={speaker.id}
                  className="flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs text-white/70"
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ background: speaker.color }}
                  />
                  <span className="min-w-0 truncate font-khmer">{speaker.label}</span>
                </span>
              ))}
            </div>
          </div>
        </>
      )}

      {/* Body: track headers + scrollable tracks */}
      <div className="flex min-h-0 flex-1">
        {/* Left track-header column (fixed, never scrolls horizontally) */}
        <div className="flex w-44 shrink-0 flex-col border-r border-white/[0.06]">
          <div className="flex h-7 shrink-0 items-center border-b border-white/[0.06] px-2" aria-hidden={!reference}>
            {reference && speakers.length > 0 && (
              <button
                type="button"
                onClick={() => setLegendOpen((value) => !value)}
                aria-expanded={legendOpen}
                title="តួអង្គទាំងអស់ (All speakers)"
                className="flex items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs text-white/70 transition hover:bg-white/[0.06] hover:text-white"
              >
                <span className="flex -space-x-1" aria-hidden>
                  {speakers.slice(0, 3).map((speaker) => (
                    <span
                      key={speaker.id}
                      className="h-2.5 w-2.5 rounded-full border border-black/40"
                      style={{ background: speaker.color }}
                    />
                  ))}
                </span>
                <span className="font-khmer">{speakers.length} តួអង្គ</span>
              </button>
            )}
          </div>
          <TrackHeader
            icon={<Film size={14} />}
            code="V"
            name="វីដេអូ"
            heightClass="h-9"
            muted={muted}
            solo={solo}
            visible={trackVisible.video}
            onToggleVisible={() => setTrackVisible((v) => ({ ...v, video: !v.video }))}
          />
          <TrackHeader
            icon={<Music size={14} />}
            code="A"
            name="សំឡេងដើម/ផ្ទៃ"
            heightClass="h-9"
            track="background"
            muted={muted}
            solo={solo}
            onToggleMute={onToggleMute}
            onToggleSolo={onToggleSolo}
            visible={!muted.background}
            onToggleVisible={() => onToggleMute?.("background")}
          />
          <TrackHeader
            icon={<Captions size={14} />}
            code="S"
            name="អត្ថបទរត់"
            heightClass="h-9"
            track="captions"
            muted={muted}
            solo={solo}
            onToggleMute={onToggleMute}
            onToggleSolo={onToggleSolo}
            visible={!muted.captions}
            onToggleVisible={() => onToggleMute?.("captions")}
          />
          <TrackHeader
            icon={<AudioLines size={14} />}
            code="A2"
            name="សំឡេងខ្មែរ"
            heightClass="h-9"
            track="dub"
            muted={muted}
            solo={solo}
            onToggleMute={onToggleMute}
            onToggleSolo={onToggleSolo}
            visible={!muted.dub}
            onToggleVisible={() => onToggleMute?.("dub")}
          />
          <TrackHeader
            icon={<Sparkles size={14} />}
            code="FX"
            name="ស្រទាប់លើ"
            heightClass="h-8"
            muted={muted}
            solo={solo}
            visible={trackVisible.fx}
            onToggleVisible={() => setTrackVisible((v) => ({ ...v, fx: !v.fx }))}
          />
        </div>

        {/* Right scrollable area: ruler + tracks share one horizontal scroll */}
        <div
          ref={viewportRef}
          onScroll={() => {
            // One report per animation frame at most — scroll events fire
            // far more often than the overview can usefully repaint.
            if (scrollReportQueuedRef.current) return;
            scrollReportQueuedRef.current = true;
            requestAnimationFrame(() => {
              scrollReportQueuedRef.current = false;
              reportViewport();
            });
          }}
          className="relative min-w-0 flex-1 overflow-auto bg-black/20 [scrollbar-color:rgba(255,255,255,.22)_transparent] [scrollbar-width:thin]"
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
              {ticks.map((tick, i) => {
                const isFirst = i === 0;
                const isLast = i === ticks.length - 1;
                return (
                  <span
                    key={`${i}-${Math.round(tick)}`}
                    className="absolute top-0 flex h-7 flex-col items-center whitespace-nowrap pt-1"
                    style={{
                      ...leftStyle(tick),
                      transform: isFirst
                        ? "translateX(0)"
                        : isLast
                          ? "translateX(-100%)"
                          : "translateX(-50%)",
                    }}
                  >
                    <span className="text-xs tabular-nums leading-none text-white/55">
                      {formatTime(tick)}
                    </span>
                    <span className="mt-[3px] h-[5px] w-px bg-white/25" aria-hidden />
                  </span>
                );
              })}
            </div>

            {/* V Video */}
            <div className="relative h-9 border-b border-white/[0.06]" {...rowSeekProps}>
              {trackVisible.video ? videoBlocks : null}
            </div>

            {/* A Original/background audio — real waveform bars when the
                backend provides them; flat + labelled when it does not.
                Original dialogue stays muted in preview; this track is the
                separated background (music/ambience) the export mixes. */}
            <div className="relative h-9 border-b border-white/[0.06]" {...rowSeekProps}>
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
                <Music size={13} className="relative z-10 shrink-0 text-sky-300/80" />
                {hasWaveform ? (
                  <span className="flex h-full min-w-0 flex-1 items-center gap-[1px] py-1" aria-hidden="true">
                    {bars.map((peak, i) => (
                      <span
                        key={i}
                        className="min-w-0 flex-1 rounded-sm bg-sky-300/60"
                        style={{ height: `${Math.max(8, peak * 100)}%` }}
                      />
                    ))}
                  </span>
                ) : (
                  <span className="truncate font-khmer text-xs font-medium text-sky-100/80">
                    សំឡេងផ្ទៃខាងក្រោយ · គ្មាន waveform
                  </span>
                )}
              </div>
            </div>

            {/* S Subtitles */}
            <div className="relative h-9 border-b border-white/[0.06]" {...rowSeekProps}>
              {captionBlocks}
            </div>

            {/* A2 Dubbed TTS */}
            <div className="relative h-9 border-b border-white/[0.06]" {...rowSeekProps}>
              {segments.length > 0 && !segments.some((segment) => segment.audio_url || segment.tts_status === "ready") && (
                <span className="pointer-events-none absolute left-2 top-1/2 z-10 -translate-y-1/2 font-khmer text-xs text-amber-300">
                  TTS មិនទាន់រួចរាល់ — ត្រូវបង្កើតសំឡេងឡើងវិញ
                </span>
              )}
              {dubBlocks}
            </div>

            {/* FX Overlay / creator badge timing */}
            <div className="relative h-8 border-b border-white/[0.06]" {...rowSeekProps}>
              {trackVisible.fx && fxEnabled ? (
                <div
                  className="absolute top-1 bottom-1 flex items-center gap-1.5 overflow-hidden rounded-md border border-fuchsia-400/40 bg-fuchsia-400/15 px-2"
                  style={pxPerSec > 0 ? { left: 0, width: Math.max(2, displayDuration * pxPerSec) } : { left: 0, width: "100%" }}
                >
                  <Sparkles size={13} className="shrink-0 text-fuchsia-200/90" />
                  <span className="truncate font-khmer text-xs font-medium text-fuchsia-100/90">{fxLabel}</span>
                </div>
              ) : (
                <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 font-khmer text-xs text-white/40">
                  {trackVisible.fx ? "ស្រទាប់លើបិទ" : "ស្រទាប់លើបានលាក់"}
                </span>
              )}
            </div>

            {/* Playhead — one line spanning ruler + all tracks */}
            <div
              className="pointer-events-none absolute bottom-0 top-0 z-30 w-0.5 bg-red-500"
              style={pxPerSec > 0 ? { left: playhead * pxPerSec } : { left: `${playheadPercent}%` }}
            >
              <span className="absolute -left-[4px] top-0 h-[9px] w-[9px] rounded-full bg-red-500 " />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
