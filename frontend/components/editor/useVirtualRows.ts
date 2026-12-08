"use client";

/**
 * Custom windowing virtualizer for the editor lines list (Phase 6 of the editor UI rebuild).
 *
 * `useVirtualRows` renders only the rows in (and just around) the visible
 * viewport of a scroll container, with spacer rows above and below holding
 * the full scroll height — so a 2,300+ line project scrolls smoothly
 * instead of mounting hundreds of heavy rows (each with an AutoTextarea,
 * an AudioButton and four buttons). No new npm dependency: the installer
 * cannot run `npm install` on the user's PC.
 *
 * Why measured heights, not a fixed row height: a row's height is NOT
 * fixed. The Khmer AutoTextarea grows with its content
 * (`Math.max(minHeight, scrollHeight)`), and a row with a long Khmer
 * line, several flag chips or a wrapped voice name is taller than a
 * short one. A fixed-height virtualizer would clip those rows or drift
 * the scroll position. So every rendered row is measured
 * (`offsetHeight`) and cached by segment id; rows never rendered yet
 * use VIRTUAL_ROW_ESTIMATE (148px — a typical row: 20px cell padding +
 * one Chinese source line + a 48px Khmer textarea + one chips row).
 * When a measurement corrects an estimate, the offsets are recomputed
 * and the window re-renders; the scroll position can shift by the
 * correction on rows above the viewport. That is the standard
 * estimate-then-measure trade-off, and it is the only honest option
 * without freezing the textarea height (which would change editing).
 *
 * Scroll-to-selected: when `selectedId` changes (prev/next line,
 * Timeline click, row click) and the selected row is outside the
 * current viewport, the container scrolls just enough to bring it into
 * view, centred. A row that is already fully visible is left alone, so
 * clicking a row never yanks the list. The Timeline scrolls
 * horizontally to the same selection; this hook is the list's vertical
 * half of that behaviour.
 *
 * The caller (SegmentList) owns the scroll container and renders the
 * window: `{topSpacer > 0 && <tr spacer/>}{window rows}{bottomSpacer > 0
 * && <tr spacer/>}`. The spacer rows are plain
 * `<tr><td colSpan={6} style={{height}} /></tr>` inside the same
 * `<table>` — the table keeps its columns, its sticky header and every
 * row feature exactly as before.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type UIEvent,
} from "react";

/** Fallback height (px) for a row that has never been measured. */
export const VIRTUAL_ROW_ESTIMATE = 148;

/** Rows rendered above/below the visible viewport, so fast scrolling
 *  never shows a gap. */
const VIRTUAL_OVERSCAN = 5;

export interface VirtualRowsOptions {
  /** The scroll container (SegmentList's panel div). */
  containerRef: { current: HTMLElement | null };
  /** Id of the selected line, for scroll-to-selected. */
  selectedId?: number | null;
  /** Override the estimated row height (tests / tuning). */
  estimatedRowHeight?: number;
  /** Override the overscan (rows rendered past the viewport). */
  overscan?: number;
}

export interface VirtualRows {
  /** First rendered row index (inclusive). */
  startIndex: number;
  /** Last rendered row index (exclusive) — `items.slice(startIndex, endIndex)`. */
  endIndex: number;
  /** Height (px) of the spacer row above the window. */
  topSpacer: number;
  /** Height (px) of the spacer row below the window. */
  bottomSpacer: number;
  /** Full scroll height (px) — top + window + bottom. */
  totalHeight: number;
  /** Attach to the scroll container's onScroll. */
  onScroll: (event: UIEvent<HTMLDivElement>) => void;
  /** Attach to each rendered row: `ref={rowRef(segment.id)}`. */
  rowRef: (id: number) => (el: HTMLTableRowElement | null) => void;
}

export function useVirtualRows<T extends { id: number }>(
  items: readonly T[],
  options: VirtualRowsOptions,
): VirtualRows {
  const { containerRef, selectedId = null } = options;
  const estimated = options.estimatedRowHeight ?? VIRTUAL_ROW_ESTIMATE;
  const overscan = options.overscan ?? VIRTUAL_OVERSCAN;

  // Measured row heights, by segment id. Survives re-renders and filter
  // changes; a row is re-measured every render while it is on screen, so
  // typing in the Khmer textarea (which grows the row) is picked up.
  const heightsRef = useRef(new Map<number, number>());
  const rowElsRef = useRef(new Map<number, HTMLElement>());
  const [heightsVersion, setHeightsVersion] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);

  // Per-row heights in list order (measured, else the estimate), then the
  // cumulative offsets: offsets[i] is the y of row i, offsets[n] the total.
  const heights = useMemo(
    () => items.map((item) => heightsRef.current.get(item.id) ?? estimated),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, heightsVersion, estimated],
  );
  const offsets = useMemo(() => {
    const next = new Array<number>(items.length + 1);
    next[0] = 0;
    for (let i = 0; i < items.length; i += 1) next[i + 1] = next[i] + heights[i];
    return next;
  }, [items, heights]);
  const totalHeight = offsets[items.length] ?? 0;

  // Window: binary-search the first row whose bottom edge is below the
  // viewport top, and the first row whose top edge is at/below the
  // viewport bottom; then pad by the overscan on both sides.
  const { startIndex, endIndex, topSpacer, bottomSpacer } = useMemo(() => {
    const n = items.length;
    if (n === 0 || viewportHeight <= 0) {
      const end = Math.min(n, VIRTUAL_OVERSCAN);
      return {
        startIndex: 0,
        endIndex: end,
        topSpacer: 0,
        bottomSpacer: totalHeight - offsets[end],
      };
    }
    // First index i with offsets[i] > value (offsets has n+1 entries).
    const firstAbove = (value: number): number => {
      let lo = 0;
      let hi = offsets.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (offsets[mid] <= value) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const firstVisible = Math.max(0, Math.min(n - 1, firstAbove(scrollTop) - 1));
    const firstBelow = Math.min(n, firstAbove(scrollTop + viewportHeight));
    const start = Math.max(0, firstVisible - overscan);
    const end = Math.min(n, firstBelow + overscan);
    return {
      startIndex: start,
      endIndex: end,
      topSpacer: offsets[start],
      bottomSpacer: totalHeight - offsets[end],
    };
  }, [items.length, offsets, totalHeight, scrollTop, viewportHeight, overscan]);

  // Viewport height: measured on mount and on resize (same pattern as
  // Timeline's viewport-width measurement). Scroll events also refresh
  // it, so a container that starts at height 0 still recovers.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    const update = () => setViewportHeight(el.clientHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef]);

  // Measure every rendered row after each render. Only a real change
  // bumps the version (which recomputes offsets + window), so this
  // settles after one extra render instead of looping.
  useEffect(() => {
    let changed = false;
    for (const [id, el] of rowElsRef.current) {
      const height = el.offsetHeight;
      if (height > 0 && heightsRef.current.get(id) !== height) {
        heightsRef.current.set(id, height);
        changed = true;
      }
    }
    if (changed) setHeightsVersion((version) => version + 1);
  });

  // Scroll-to-selected: only when the selection changes, and only when
  // the selected row is not already fully visible. The scroll lands the
  // row centred in the viewport (clamped to the scroll range).
  useEffect(() => {
    if (selectedId == null) return;
    const el = containerRef.current;
    if (!el) return;
    const index = items.findIndex((item) => item.id === selectedId);
    if (index < 0) return;
    const top = offsets[index];
    const height = heights[index] ?? estimated;
    const viewTop = el.scrollTop;
    const viewBottom = viewTop + el.clientHeight;
    if (top >= viewTop && top + height <= viewBottom) return;
    const maxScroll = Math.max(0, totalHeight - el.clientHeight);
    el.scrollTop = Math.max(
      0,
      Math.min(maxScroll, top - el.clientHeight / 2 + height / 2),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    setScrollTop(event.currentTarget.scrollTop);
    setViewportHeight(event.currentTarget.clientHeight);
  }, []);

  const rowRef = useCallback(
    (id: number) => (el: HTMLTableRowElement | null) => {
      if (el) rowElsRef.current.set(id, el);
      else rowElsRef.current.delete(id);
    },
    [],
  );

  return {
    startIndex,
    endIndex,
    topSpacer,
    bottomSpacer,
    totalHeight,
    onScroll,
    rowRef,
  };
}
