/**
 * Timeline overview strip (Phase 7 of the editor UI rebuild).
 *
 * A compact minimap of the whole project, rendered in the dock above the
 * Timeline. Everything it shows comes from real data only:
 * - every segment as a block coloured by its speaker colour,
 * - the playhead position (from the video time),
 * - the currently visible window (from the Timeline's viewport reports).
 *
 * Clicking the track seeks the playhead there; dragging the window
 * rectangle scrolls the Timeline to that part. Keyboard: focus the track
 * and use Left/Right to seek 10s (Home/End jump to the ends).
 *
 * 2,300+ lines never mount 2,300 nodes: at or below
 * TIMELINE_OVERVIEW_MAX_BLOCKS segments each segment gets its own exact
 * block; above that the duration is split into at most that many time
 * buckets and each bucket shows the colour of the segment that fills
 * most of it. Empty buckets render nothing.
 *
 * Phase 9: the bucket build was O(buckets x segments) — 360 x 2,300 =
 * 828,000 overlap checks per recompute. It is now one pass over the
 * segments (each segment is added to the buckets it overlaps), and the
 * block list renders through a memoized OverviewBlocks child, so a
 * playhead tick (10x/s while the video plays) no longer re-creates the
 * ~350 block elements.
 *
 * Khmer first, English only in tooltips. No fake data: with no segments
 * the strip says so; with no viewport report yet the window is hidden
 * (it appears on the first report, never as a guess).
 */
"use client";

import { memo, useCallback, useMemo, useRef, useState } from "react";
import type { Segment, Speaker } from "@/lib/types";
import { formatTime } from "@/lib/utils";
import { t } from "@/lib/i18n";

export interface TimelineView {
  /** Pixels the Timeline viewport is scrolled right by. */
  scrollLeft: number;
  /** Visible width of the Timeline viewport, in pixels. */
  clientWidth: number;
  /** Full width of the Timeline content, in pixels. */
  contentWidth: number;
}

export interface TimelineOverviewProps {
  segments: Segment[];
  speakers: Speaker[];
  /** Total timeline length in seconds; falls back to the max segment end. */
  duration?: number;
  /** Current playhead time in seconds (from the video). */
  playhead: number;
  /** The Timeline's visible window; null until the first viewport report. */
  view: TimelineView | null;
  onSeek: (time: number) => void;
  onScrollTo: (scrollLeftPx: number) => void;
}

/** Most blocks ever mounted in the overview track. */
export const TIMELINE_OVERVIEW_MAX_BLOCKS = 360;

/** Speaker colour fallback — the same fallback Timeline uses. */
const FALLBACK_SPEAKER_COLOR = "#34d399";

interface OverviewBlock {
  leftPct: number;
  widthPct: number;
  color: string;
  title: string;
}

/**
 * Build the overview blocks from real segments. Exact per-segment blocks
 * up to TIMELINE_OVERVIEW_MAX_BLOCKS segments; above that, time buckets
 * (at most MAX_BLOCKS of them), each coloured by the segment that fills
 * most of the bucket. Zero-length segments render nothing.
 */
function buildBlocks(
  segments: Segment[],
  speakerColor: (segment: Segment) => string,
  total: number,
): OverviewBlock[] {
  if (segments.length === 0 || total <= 0) return [];
  if (segments.length <= TIMELINE_OVERVIEW_MAX_BLOCKS) {
    return segments
      .filter((segment) => segment.end > segment.start)
      .map((segment) => ({
        leftPct: (segment.start / total) * 100,
        widthPct: ((segment.end - segment.start) / total) * 100,
        color: speakerColor(segment),
        title: `#${segment.idx + 1} · ${formatTime(segment.start)}–${formatTime(segment.end)}`,
      }));
  }
  const bucketCount = TIMELINE_OVERVIEW_MAX_BLOCKS;
  const bucketSeconds = total / bucketCount;
  // Phase 9 — one pass, not buckets x segments: each segment is added to
  // the buckets it overlaps (usually one — a 2s line in a 12.5s bucket)
  // and each bucket keeps the segment with the largest overlap. The old
  // code scanned all 2,300 segments for every one of the 360 buckets
  // (828,000 overlap checks per recompute). No ordering assumption: the
  // bucket range is computed from the segment's own start/end.
  const best: (Segment | null)[] = new Array(bucketCount).fill(null);
  const bestOverlap = new Array<number>(bucketCount).fill(0);
  for (const segment of segments) {
    if (segment.end <= segment.start) continue;
    const first = Math.max(0, Math.floor(segment.start / bucketSeconds));
    if (first > bucketCount - 1) continue;
    const last = Math.min(
      bucketCount - 1,
      Math.floor((segment.end - 1e-9) / bucketSeconds),
    );
    for (let i = first; i <= last; i++) {
      const overlap =
        Math.min(segment.end, (i + 1) * bucketSeconds) -
        Math.max(segment.start, i * bucketSeconds);
      if (overlap > bestOverlap[i]) {
        bestOverlap[i] = overlap;
        best[i] = segment;
      }
    }
  }
  const blocks: OverviewBlock[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const segment = best[i];
    if (!segment) continue;
    blocks.push({
      leftPct: (i / bucketCount) * 100,
      widthPct: 100 / bucketCount,
      color: speakerColor(segment),
      title: `#${segment.idx + 1} · ${formatTime(segment.start)}–${formatTime(segment.end)}`,
    });
  }
  return blocks;
}

/**
 * Phase 9 — the block list, memoized: `blocks` is a useMemo'd array whose
 * identity only changes when the segments change, so a playhead tick
 * (which re-renders this component 10x/s while the video plays) skips
 * re-creating all ~350 block elements and only moves the playhead.
 */
const OverviewBlocks = memo(function OverviewBlocks({
  blocks,
}: {
  blocks: OverviewBlock[];
}) {
  return (
    <>
      {blocks.map((block, i) => (
        <span
          key={i}
          className="editor-overview-block"
          title={block.title}
          style={{
            left: `${block.leftPct}%`,
            width: `${block.widthPct}%`,
            background: block.color,
          }}
        />
      ))}
    </>
  );
});

export function TimelineOverview({
  segments,
  speakers,
  duration: durationProp,
  playhead,
  view,
  onSeek,
  onScrollTo,
}: TimelineOverviewProps) {
  const speakerMap = useMemo(
    () => new Map(speakers.map((speaker) => [speaker.id, speaker.color])),
    [speakers],
  );
  const speakerColor = useCallback(
    (segment: Segment) =>
      speakerMap.get(segment.speaker_id || "") || FALLBACK_SPEAKER_COLOR,
    [speakerMap],
  );
  // Same total rule as Timeline: the duration prop, else the max segment
  // end, never below 1s (an empty project still renders a 1s strip).
  // Phase 9 — a plain loop, not Math.max(...segments.map(...)): the old
  // form allocated a 2,300-element array and spread it on every recompute.
  const maxEnd = useMemo(() => {
    let max = 0;
    for (const segment of segments) {
      if (segment.end > max) max = segment.end;
    }
    return max;
  }, [segments]);
  const total = Math.max(1, durationProp ?? maxEnd, maxEnd);
  const blocks = useMemo(
    () => buildBlocks(segments, speakerColor, total),
    [segments, speakerColor, total],
  );

  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startScrollLeft: number;
  } | null>(null);
  const rafRef = useRef(0);
  const pendingScrollRef = useRef<number | null>(null);
  // While the window is being dragged the rect follows the pointer
  // immediately (optimistic); the Timeline's scroll report catches up.
  const [dragScrollLeft, setDragScrollLeft] = useState<number | null>(null);

  const playheadPct = Math.max(0, Math.min(100, (playhead / total) * 100));

  // Visible window, in track percentages. Null until the Timeline reports
  // its viewport — the window is hidden rather than guessed.
  const windowPct = useMemo(() => {
    if (!view || view.contentWidth <= 0) return null;
    const scrollLeft = dragScrollLeft ?? view.scrollLeft;
    return {
      left: Math.max(0, Math.min(100, (scrollLeft / view.contentWidth) * 100)),
      width: Math.max(
        0,
        Math.min(100, (view.clientWidth / view.contentWidth) * 100),
      ),
    };
  }, [view, dragScrollLeft]);
  const visiblePct = windowPct ? Math.round(windowPct.width) : null;

  const clampScroll = useCallback(
    (px: number) => {
      if (!view) return 0;
      return Math.max(
        0,
        Math.min(Math.max(0, view.contentWidth - view.clientWidth), px),
      );
    },
    [view],
  );

  const seekFromClientX = useCallback(
    (clientX: number) => {
      const track = trackRef.current;
      if (!track || total <= 0) return;
      const rect = track.getBoundingClientRect();
      const fraction = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      onSeek(fraction * total);
    },
    [onSeek, total],
  );

  const handleTrackPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const track = trackRef.current;
    if (!track) return;
    const windowEl = (event.target as HTMLElement).closest(
      ".editor-overview-window",
    );
    if (windowEl && view) {
      // Drag the window: the Timeline scrolls with the pointer.
      event.preventDefault();
      track.setPointerCapture(event.pointerId);
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startScrollLeft: view.scrollLeft,
      };
      return;
    }
    // Click anywhere else seeks the playhead there.
    seekFromClientX(event.clientX);
  };

  const handleTrackPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const track = trackRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !track || !view) return;
    const rect = track.getBoundingClientRect();
    const dxPx = ((event.clientX - drag.startX) / rect.width) * view.contentWidth;
    const next = clampScroll(drag.startScrollLeft + dxPx);
    setDragScrollLeft(next);
    // One scroll request per animation frame — pointermove fires faster
    // than the Timeline needs to hear about. The latest value wins.
    pendingScrollRef.current = next;
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      if (pendingScrollRef.current !== null) {
        onScrollTo(pendingScrollRef.current);
        pendingScrollRef.current = null;
      }
    });
  };

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragScrollLeft(null);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      onSeek(Math.max(0, playhead - 10));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      onSeek(Math.min(total, playhead + 10));
    } else if (event.key === "Home") {
      event.preventDefault();
      onSeek(0);
    } else if (event.key === "End") {
      event.preventDefault();
      onSeek(total);
    }
  };

  return (
    <div className="editor-timeline-overview">
      <div className="editor-overview-head">
        <span className="editor-overview-title font-khmer">
          {t("editor", "overviewTitle")}
        </span>
        <span className="editor-overview-meta tabular-nums">
          {segments.length} {t("editor", "overviewLines")} · {formatTime(total)}
        </span>
        {visiblePct !== null ? (
          <span className="editor-overview-visible tabular-nums">
            {t("editor", "overviewVisible")} {visiblePct}%
          </span>
        ) : null}
      </div>
      <div
        ref={trackRef}
        className="editor-overview-track"
        role="slider"
        tabIndex={0}
        aria-label={t("editor", "overviewSeekLabel")}
        aria-valuemin={0}
        aria-valuemax={Math.round(total)}
        aria-valuenow={Math.round(playhead)}
        aria-valuetext={`${formatTime(playhead)} / ${formatTime(total)}`}
        title={t("editor", "overviewSeekTitle")}
        onPointerDown={handleTrackPointerDown}
        onPointerMove={handleTrackPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={handleKeyDown}
      >
        {blocks.length === 0 ? (
          <span className="editor-overview-empty font-khmer">
            {t("editor", "overviewEmpty")}
          </span>
        ) : (
          <OverviewBlocks blocks={blocks} />
        )}
        {windowPct ? (
          <span
            className="editor-overview-window"
            title={t("editor", "overviewWindowTitle")}
            style={{
              left: `${windowPct.left}%`,
              width: `${windowPct.width}%`,
            }}
          />
        ) : null}
        <span
          className="editor-overview-playhead"
          style={{ left: `${playheadPct}%` }}
          aria-hidden="true"
        />
      </div>
    </div>
  );
}
