"use client";

import { memo, useEffect, useMemo, useRef, type ReactNode } from "react";
import Link from "next/link";
import { useVirtualRows } from "./useVirtualRows";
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

// Phase 6 — true virtualization replaces the F11 pagination (100
// rows/page + "Load more"): at 2,300+ lines the old code mounted hundreds
// of heavy rows and the page grew unboundedly. ./useVirtualRows renders
// only the rows in (and just around) the visible viewport, with spacer
// rows above/below holding the scroll height. No new npm dependency, no
// change to what any row control does. Row heights are MEASURED (the
// Khmer AutoTextarea grows with its content), with 148px as the estimate
// for rows never rendered yet — see useVirtualRows.ts.

// Shark-structure table rebuild: the old vertical card list is now a
// compact table (checkbox | START | END | DUB TEXT | VOICE PROFILE |
// AUDIO) so hundreds of segments fit on screen next to the preview.
// Every row control is the same handler the cards used — text edits
// autosave, speaker changes persist, audio/regenerate/refine/lock all
// call the same props. There is deliberately NO Add Line / Delete
// button: api.ts has no addSegment/deleteSegment endpoint, so those
// buttons would be fake. Editing happens by clicking a row (selects it
// for the Inspector) and typing in its DUB TEXT cell.
// Phase 9 — one memoized row. A row re-renders ONLY when its own props
// change: its segment object (the store replaces just the edited segment
// — see useEditorStore.persistSegment), its selection/checked state, its
// save state, or its flags. A playhead tick, a scroll that leaves this row
// on screen, or another row's edit all skip it. The row's own handlers
// (row click, textarea change, per-row buttons) are created inside this
// render, so they never defeat the memo.
// Safety notes: `segmentFlags` must be a stable array — the parent passes
// `flagMap[id] ?? NO_FLAGS` (a shared module-level empty array), never a
// fresh `[]` literal. `speaker` comes from the memoized speaker map and
// `speakerOptions` from the memoized option list, so both keep identity.
const SegmentRow = memo(function SegmentRow({
  segment,
  speaker,
  saveState,
  segmentFlags,
  selected,
  checked,
  bulkSelect,
  speakerOptions,
  rowRef,
  onSelect,
  onTextChange,
  onRefine,
  onRegen,
  onToggleLock,
  onSpeakerChange,
  onToggleChecked,
}: {
  segment: Segment;
  speaker: Speaker | undefined;
  saveState: "saving" | "saved" | "error" | undefined;
  segmentFlags: SegmentFlag[];
  selected: boolean;
  checked: boolean;
  bulkSelect: boolean;
  speakerOptions: ReactNode;
  rowRef: (id: number) => (el: HTMLTableRowElement | null) => void;
  onSelect: (id: number) => void;
  onTextChange: (id: number, text: string) => void;
  onRefine: (segment: Segment) => void;
  onRegen: (segment: Segment) => void;
  onToggleLock: (segment: Segment) => void;
  onSpeakerChange: (segment: Segment, speakerId: string) => void;
  onToggleChecked?: (id: number) => void;
}) {
  return (
    <tr
      ref={rowRef(segment.id)}
      onClick={() => onSelect(segment.id)}
      className={cn(
        "cursor-pointer transition-colors",
        segment.non_dialogue && "opacity-45",
        selected ? "bg-emerald-400/[0.05]" : "hover:bg-white/[0.02]"
      )}
    >
      <td className="px-2 py-2.5 text-center align-top">
        <input
          type="checkbox"
          checked={checked}
          onChange={() =>
            bulkSelect ? onToggleChecked?.(segment.id) : onSelect(segment.id)
          }
          onClick={(event) => event.stopPropagation()}
          aria-label={
            bulkSelect
              ? `ជ្រើសប្រយោគ #${segment.idx + 1} សម្រាប់ធ្វើជាក្រុម (Select line #${segment.idx + 1} for bulk actions)`
              : `ជ្រើសប្រយោគ #${segment.idx + 1}`
          }
          title={
            bulkSelect
              ? "ជ្រើសសម្រាប់ធ្វើជាក្រុម — ចុចជួរដេកដើម្បីជ្រើសសម្រាប់ Inspector (Bulk-select; click the row to select for the Inspector)"
              : `ជ្រើសប្រយោគ #${segment.idx + 1}`
          }
          className="h-4 w-4 shrink-0 cursor-pointer accent-emerald-400"
        />
        <span
          className="mx-auto mt-1 grid h-7 w-7 place-items-center rounded-lg border text-[11px] font-semibold"
          style={{
            borderColor: `${speaker?.color || "#34d399"}44`,
            background: `${speaker?.color || "#34d399"}18`,
            color: speaker?.color || "#34d399",
          }}
        >
          {segment.idx + 1}
        </span>
        {saveState === "saving" ? (
          <Loader2 size={11} className="mx-auto mt-1 animate-spin text-cyan-300" />
        ) : saveState === "error" ? (
          <span className="mt-1 block text-xs text-rose-400" title="រក្សាទុកមិនបានសម្រេច">
            !
          </span>
        ) : saveState === "saved" ? (
          <Check size={11} className="mx-auto mt-1 text-emerald-400" />
        ) : null}
      </td>
      <td className="whitespace-nowrap px-2 py-2.5 align-top text-xs tabular-nums text-white/70">
        {formatTime(segment.start, true)}
      </td>
      <td className="whitespace-nowrap px-2 py-2.5 align-top text-xs tabular-nums text-white/70">
        {formatTime(segment.end, true)}
      </td>
      <td
        className="min-w-[220px] px-2 py-2.5 align-top"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="line-clamp-1 pr-1 text-[11px] text-white/45">
          {segment.text_zh}
        </div>
        <div className="mt-1.5">
          <AutoTextarea
            value={segment.text_km_final || segment.text_km_draft}
            onChange={(value) => onTextChange(segment.id, value)}
            disabled={segment.locked}
            minHeight={48}
            placeholder="អត្ថបទខ្មែរ…"
            className={cn(
              "bg-black/25 px-3 py-2 text-sm leading-[1.75]",
              selected && "border-white/15 bg-black/35"
            )}
          />
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {segment.refined ? (
            <span className="chip chip-jade py-0.5 text-[11px]">កែសម្រួលរួច</span>
          ) : (
            <span className="chip py-0.5 text-[11px]">សេចក្តីព្រាង</span>
          )}
          {segment.non_dialogue && (
            <span
              className="chip py-0.5 text-[11px]"
              title={segment.dialogue_reason || "non-dialogue"}
            >
              មិនមែនសន្ទនា
            </span>
          )}
          {segment.locked && (
            <span className="chip chip-gold py-0.5 text-[11px]">
              <Lock size={10} /> ចាក់សោ
            </span>
          )}
          {segmentFlags.length > 0 && (
            <span
              className="chip chip-rose py-0.5 text-[11px]"
              title={segmentFlags.map((flag) => flag.reason).join(" · ")}
            >
              <Flag size={10} /> {segmentFlags.length}
            </span>
          )}
        </div>
      </td>
      <td className="px-2 py-2.5 align-top" onClick={(event) => event.stopPropagation()}>
        <select
          value={segment.speaker_id || ""}
          onChange={(event) => onSpeakerChange(segment, event.target.value)}
          aria-label={`តួអង្គសម្រាប់ប្រយោគ #${segment.idx + 1}`}
          className="w-full max-w-[148px] cursor-pointer rounded-full border border-white/10 bg-black/30 px-2.5 py-1.5 font-khmer text-xs text-white/65 outline-none transition hover:border-white/20"
        >
          <option value="" disabled>
            តួអង្គ
          </option>
          {speakerOptions}
        </select>
        <div className="mt-1.5 truncate text-[11px] text-white/45" title={speaker?.voice || ""}>
          {speaker?.voice || "—"}
        </div>
      </td>
      <td className="px-2 py-2.5 align-top" onClick={(event) => event.stopPropagation()}>
        <div className="flex flex-wrap items-center gap-1">
          <AudioButton
            src={segment.audio_url}
            compact
            className="h-8 w-8 shrink-0 rounded-lg p-0"
            onError={() => undefined}
          />
          <button
            type="button"
            onClick={() => onRegen(segment)}
            disabled={segment.locked}
            title="បង្កើតសំឡេងឡើងវិញ"
            aria-label={`បង្កើតសំឡេងឡើងវិញសម្រាប់ប្រយោគ #${segment.idx + 1}`}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-white/45 transition hover:bg-white/[0.06] hover:text-emerald-300 disabled:opacity-30"
          >
            <RefreshCw size={13} />
          </button>
          <button
            type="button"
            onClick={() => onRefine(segment)}
            disabled={segment.locked}
            title="កែសម្រួលប្រយោគនេះ"
            aria-label={`កែសម្រួលប្រយោគ #${segment.idx + 1}`}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-white/45 transition hover:bg-white/[0.06] hover:text-gold-400 disabled:opacity-30"
          >
            <Sparkles size={13} />
          </button>
          <button
            type="button"
            onClick={() => onToggleLock(segment)}
            title={segment.locked ? "ដោះសោ" : "ចាក់សោ"}
            aria-label={segment.locked ? `ដោះសោប្រយោគ #${segment.idx + 1}` : `ចាក់សោប្រយោគ #${segment.idx + 1}`}
            className={cn(
              "grid h-8 w-8 shrink-0 place-items-center rounded-lg transition hover:bg-white/[0.06]",
              segment.locked ? "text-gold-400" : "text-white/40 hover:text-white/70"
            )}
          >
            {segment.locked ? <Lock size={13} /> : <LockOpen size={13} />}
          </button>
        </div>
        <div className="mt-1.5 text-[11px] text-white/45">
          {segment.tts_status === "ready"
            ? "Ready"
            : segment.tts_status === "failed" || segment.tts_status === "error"
              ? "Failed — ត្រូវបង្កើតឡើងវិញ"
              : segment.tts_status === "synthesizing"
                ? "កំពុងបង្កើត…"
                : "Pending"}
        </div>
      </td>
    </tr>
  );
});

/** Shared empty flags array (Phase 9): see the SegmentRow note above. */
const NO_FLAGS: SegmentFlag[] = [];

function SegmentListInner({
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
  checkedIds,
  onToggleChecked,
  onToggleCheckedAll,
  totalCount,
  onClearFilters,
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
  /** Bulk selection (Phase 5): ids checked for bulk actions. When
   *  `onToggleChecked` is absent the row checkbox keeps its old meaning
   *  (select this line for the Inspector). */
  checkedIds?: ReadonlySet<number>;
  onToggleChecked?: (id: number) => void;
  /** Toggle all of the given (filtered) ids at once — the header checkbox.
   *  With no pagination (Phase 6) that is the whole filtered list. */
  onToggleCheckedAll?: (ids: number[]) => void;
  /** Total lines in the project (Phase 8, segments.length from the page):
   *  when this is 0 the empty state is "no lines yet" with the import
   *  path; when it is > 0 but the filtered list is empty, the state is
   *  "no match" with a clear-filters action. Defaults to the filtered
   *  length, so a caller that does not pass it keeps the old text. */
  totalCount?: number;
  /** Clear search + speaker filter + issues-only (Phase 8). */
  onClearFilters?: () => void;
}) {
  // Phase 9 — the flag map is memoized: the old code rebuilt it from the
  // whole flags array on every render, which also gave every row a fresh
  // `segmentFlags` array and would defeat the memoized row below.
  const flagMap = useMemo(
    () =>
      flags.reduce<Record<number, SegmentFlag[]>>((acc, flag) => {
        (acc[flag.segment_id] ||= []).push(flag);
        return acc;
      }, {}),
    [flags],
  );
  // Phase 9 — speaker lookup + the voice-profile <option> list, memoized:
  // the old code ran speakers.find per row and rebuilt the whole option
  // list (one <option> per speaker per row) on every render.
  const speakerMap = useMemo(
    () => new Map(speakers.map((spk) => [spk.id, spk])),
    [speakers],
  );
  const speakerOptions = useMemo(
    () =>
      speakers.map((spk) => (
        <option key={spk.id} value={spk.id}>
          {spk.label}
        </option>
      )),
    [speakers],
  );

  // ── Virtual window (Phase 6) ───────────────────────────────────────────
  // The scroll container is this panel div (class editor-lines-virtual-
  // scroll): the center column gives it the workspace height and it is
  // the ONLY scroller in the panel — the .editor-lines-list wrapper no
  // longer scrolls (see the Phase 6 CSS section). `windowSegments` is
  // the only slice ever mounted; the spacer rows hold the rest of the
  // scroll height. Scroll-to-selected lives in the hook: when the
  // selection moves outside the viewport (prev/next line, Timeline
  // click), the container scrolls just enough to bring it into view.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const { startIndex, endIndex, topSpacer, bottomSpacer, onScroll, rowRef } =
    useVirtualRows(segments, { containerRef: scrollRef, selectedId });
  const windowSegments = segments.slice(startIndex, endIndex);
  const totalLines = totalCount ?? segments.length;
  // A new filtered list starts back at the top. The reset keys on the
  // segment ids (not the array identity) so typing in a row — which
  // rebuilds the array — never jumps the list back to the top.
  // Phase 9 — cheap change key: the old join built a ~15 KB string of all
  // 2,300 ids on EVERY render just to detect a filter change. A numeric
  // rolling hash over the same ids detects the same changes (order +
  // membership) with no allocation; it only guards the scroll-to-top
  // reset, so a hash collision would cost at most one missed reset.
  const segmentIdsKey = useMemo(() => {
    let hash = segments.length;
    for (const segment of segments) hash = (hash * 31 + segment.id) >>> 0;
    return hash;
  }, [segments]);
  const prevIdsKeyRef = useRef(segmentIdsKey);
  useEffect(() => {
    if (prevIdsKeyRef.current !== segmentIdsKey) {
      prevIdsKeyRef.current = segmentIdsKey;
      const el = scrollRef.current;
      if (el) el.scrollTop = 0;
    }
  }, [segmentIdsKey]);
  // Phase 9 — the header checkbox used to scan the whole filtered list
  // (segments.every) on every render. Memoized: only recomputed when the
  // list or the checked set changes, never on a playhead tick or scroll.
  const checkedCount = useMemo(
    () =>
      checkedIds
        ? segments.reduce(
            (n, segment) => n + (checkedIds.has(segment.id) ? 1 : 0),
            0,
          )
        : 0,
    [segments, checkedIds],
  );

  return (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      className="panel editor-lines-virtual-scroll"
    >
      <table className="w-full border-collapse text-left">
        <thead className="sticky top-0 z-10 bg-[#0c1417]">
          <tr className="border-b border-white/[0.08] text-[11px] uppercase tracking-wide text-white/50">
            <th scope="col" className="w-12 px-2 py-2.5 text-center">
              {onToggleCheckedAll ? (
                <input
                  type="checkbox"
                  checked={
                    segments.length > 0 && checkedCount === segments.length
                  }
                  onChange={() =>
                    onToggleCheckedAll(segments.map((segment) => segment.id))
                  }
                  aria-label="ជ្រើសប្រយោគទាំងអស់ដែលត្រូវនឹងតម្រង (Select all filtered lines)"
                  title="ជ្រើសប្រយោគទាំងអស់ដែលត្រូវនឹងតម្រង — ប្រយោគទាំងអស់ដែលត្រូវនឹងការស្វែងរក/តម្រងបច្ចុប្បន្ន មិនមែនត្រឹមតែជួរដេកដែលឃើញនៅលើអេក្រង់ទេ (Select all filtered lines — the whole filtered list, not just the rows on screen)"
                  className="h-4 w-4 cursor-pointer accent-emerald-400"
                />
              ) : (
                <span className="sr-only">ជ្រើស</span>
              )}
              #
            </th>
            <th scope="col" className="w-[74px] px-2 py-2.5">
              Start
              <span className="mt-0.5 block font-khmer text-[10px] normal-case text-white/40">
                ចាប់ផ្តើម
              </span>
            </th>
            <th scope="col" className="w-[74px] px-2 py-2.5">
              End
              <span className="mt-0.5 block font-khmer text-[10px] normal-case text-white/40">
                បញ្ចប់
              </span>
            </th>
            <th scope="col" className="min-w-[220px] px-2 py-2.5">
              Dub Text
              <span className="mt-0.5 block font-khmer text-[10px] normal-case text-white/40">
                អត្ថបទឌូប — ចុចដើម្បីកែ
              </span>
            </th>
            <th scope="col" className="w-[148px] px-2 py-2.5">
              Voice Profile
              <span className="mt-0.5 block font-khmer text-[10px] normal-case text-white/40">
                សំឡេងតួអង្គ
              </span>
            </th>
            <th scope="col" className="w-[148px] px-2 py-2.5">
              Audio
              <span className="mt-0.5 block font-khmer text-[10px] normal-case text-white/40">
                សំឡេង
              </span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-white/[0.05]">
          {topSpacer > 0 ? (
            <tr aria-hidden="true" className="editor-virtual-spacer" style={{ borderTopWidth: 0 }}>
              <td colSpan={6} style={{ height: topSpacer, padding: 0, border: 0 }} />
            </tr>
          ) : null}
          {windowSegments.map((segment) => (
            <SegmentRow
              key={segment.id}
              segment={segment}
              speaker={speakerMap.get(segment.speaker_id || "")}
              saveState={saveStates[segment.id]}
              segmentFlags={flagMap[segment.id] ?? NO_FLAGS}
              selected={segment.id === selectedId}
              checked={
                onToggleChecked
                  ? (checkedIds?.has(segment.id) ?? false)
                  : segment.id === selectedId
              }
              bulkSelect={Boolean(onToggleChecked)}
              speakerOptions={speakerOptions}
              rowRef={rowRef}
              onSelect={onSelect}
              onTextChange={onTextChange}
              onRefine={onRefine}
              onRegen={onRegen}
              onToggleLock={onToggleLock}
              onSpeakerChange={onSpeakerChange}
              onToggleChecked={onToggleChecked}
            />
          ))}
          {bottomSpacer > 0 ? (
            <tr aria-hidden="true" className="editor-virtual-spacer" style={{ borderTopWidth: 0 }}>
              <td colSpan={6} style={{ height: bottomSpacer, padding: 0, border: 0 }} />
            </tr>
          ) : null}
        </tbody>
      </table>

      {segments.length === 0 && totalLines === 0 ? (
        <div className="px-6 py-14 text-center">
          <div className="font-khmer text-sm text-white/60">គ្មានប្រយោគនៅឡើយ</div>
          <div className="mt-1 font-khmer text-xs leading-relaxed text-white/60">
            គម្រោងនេះមិនទាន់មានប្រយោគទេ — សូមនាំចូលពីបញ្ជីគម្រោងជាមុនសិន
          </div>
          <Link
            href="/projects"
            className="btn btn-primary btn-sm mt-4 inline-flex"
            title="ទៅនាំចូលប្រយោគ (Import lines — the project list is where video import lives)"
          >
            ទៅនាំចូលប្រយោគ
          </Link>
        </div>
      ) : segments.length === 0 ? (
        <div className="px-6 py-14 text-center">
          <div className="font-khmer text-sm text-white/60">រកមិនឃើញប្រយោគ</div>
          <div className="mt-1 font-khmer text-xs text-white/60">សូមកែការស្វែងរក ឬតម្រង</div>
          {onClearFilters ? (
            <button
              type="button"
              onClick={onClearFilters}
              className="btn btn-soft btn-sm mt-4"
              title="សម្អាតការស្វែងរក និងតម្រង (Clear search and filters)"
            >
              សម្អាតការស្វែងរក និងតម្រង
            </button>
          ) : null}
        </div>
      ) : null}

    </div>
  );
}

// Phase 9 — the list only re-renders when its own props change. Every prop
// the page passes is stable across playhead ticks (memoized segments /
// speakers / flags, useCallback handlers, state Sets), so the 0.1s
// videoTime lift while the video plays skips the list entirely.
export const SegmentList = memo(SegmentListInner);
