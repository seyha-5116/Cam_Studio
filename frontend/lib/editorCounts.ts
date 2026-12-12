/**
 * P2 — the single source of truth for editor line counts (Phase 2).
 *
 * Every count display in the editor reads from `selectEditorCounts`. No inline
 * `segments.filter(...)` counts anywhere in the page. See AUDIT.md §3 for the
 * full analysis of why the old numbers looked inconsistent.
 *
 * Definitions (also the tooltip texts shown in the status bar / action bar):
 * - total: `segments.length` — the ONLY total, everywhere. Payload counts
 *   (`segment_count`, `translated_count`, …) are never rendered as the total.
 * - ready: `tts_status === "ready"` (voice generated).
 * - missing: `total - ready` — lines with no voice yet. The "Generate N
 *   missing" scope (Phase 6).
 * - failed: `tts_status` in {"failed", "error"}.
 * - flagged: segments with >= 1 blocking flag — the "Fix Lines" scope.
 * - needsRetry: failed ∪ flagged (union) — the attention scope.
 * - locked / refined: as stored on the segment.
 *
 * Overlap rule: a line can be both ready AND flagged — ready and needsRetry
 * are not two halves of the total. Every surface that shows counts must say
 * this in its tooltip.
 */

import type { Segment } from "./types";

export interface EditorCounts {
  total: number;
  /** Dialogue lines only (non_dialogue excluded) — the voice denominator. */
  dialogueTotal: number;
  dialogueReady: number;
  nonDialogue: number;
  ready: number;
  /** Dialogue lines without a usable voice file (dialogueTotal - ready). */
  missing: number;
  failed: number;
  flagged: number;
  needsRetry: number;
  locked: number;
  refined: number;
}

export type EditorCountKey = keyof EditorCounts;

const TTS_FAILED = new Set(["failed", "error"]);

export function selectEditorCounts(
  segments: Segment[],
  flaggedIds: ReadonlySet<number>,
): EditorCounts {
  let ready = 0;
  let dialogueTotal = 0;
  let failed = 0;
  let locked = 0;
  let refined = 0;
  for (const segment of segments) {
    if (!segment.non_dialogue) dialogueTotal += 1;
    // v3.0: "ready" requires a real voice file (audio_url), not just the
    // DB flag — deleted TTS files must not count as ready anywhere.
    if (!segment.non_dialogue && segment.tts_status === "ready" && segment.audio_url) ready += 1;
    if (TTS_FAILED.has(segment.tts_status)) failed += 1;
    if (segment.locked) locked += 1;
    if (segment.refined) refined += 1;
  }
  const total = segments.length;
  const flagged = flaggedIds.size;
  // needsRetry is the UNION of failed-TTS and flagged lines, not the sum:
  // a failed line that is also flagged counts once.
  let needsRetry = 0;
  for (const segment of segments) {
    if (TTS_FAILED.has(segment.tts_status) || flaggedIds.has(segment.id)) {
      needsRetry += 1;
    }
  }
  return {
    total,
    dialogueTotal,
    dialogueReady: ready,
    nonDialogue: total - dialogueTotal,
    ready,
    missing: dialogueTotal - ready,
    failed,
    flagged,
    needsRetry,
    locked,
    refined,
  };
}

/** Khmer-first definition text per count, for tooltips. English in brackets. */
export const EDITOR_COUNT_DEFS: Record<EditorCountKey, string> = {
  dialogueTotal: "ប្រយោគសន្ទនាសរុប (Dialogue lines)",
  dialogueReady: "ប្រយោគសន្ទនាដែលមានសំឡេង (Dialogue lines with voice)",
  nonDialogue: "ប្រយោគមិនមែនសន្ទនា (Non-dialogue lines)",
  total:
    "ចំនួនប្រយោគទាំងអស់ (Total lines — segments.length)",
  ready:
    "ប្រយោគសន្ទនាដែលមានឯកសារសំឡេងពិតប្រាកដ (Dialogue lines with a real voice file)",
  missing:
    "ប្រយោគសន្ទនាដែលខ្វះឯកសារសំឡេង (Dialogue lines missing a voice file)",
  failed:
    "ប្រយោគដែលបង្កើតសំឡេងបរាជ័យ (Lines whose voice generation failed)",
  flagged:
    "ប្រយោគដែលមានសញ្ញាព្រមាន (Lines with a blocking flag — Fix Lines scope)",
  needsRetry:
    "ប្រយោគដែលត្រូវយកចិត្តទុកដាក់៖ សំឡេងបរាជ័យ ឬមានសញ្ញាព្រមាន (Attention: failed voice ∪ flagged)",
  locked:
    "ប្រយោគដែលបានចាក់សោ (Locked lines)",
  refined:
    "ប្រយោគដែលបានកែសម្រួលដោយ AI (Refined lines)",
};

/** One-line explanation of the overlap, appended to count tooltips. */
export const EDITOR_COUNT_OVERLAP_NOTE =
  "ចំណាំ៖ ប្រយោគមួយអាចទាំងមានសំឡេងរួចរាល់ និងមានសញ្ញាព្រមាន — ready និង needsRetry មិនមែនជាពីរផ្នែកនៃចំនួនសរុបទេ។ (A line can be both ready and flagged.)";
