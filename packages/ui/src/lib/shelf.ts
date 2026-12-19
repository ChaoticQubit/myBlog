import { invariant } from "./invariant";

export const SHELF_KINDS = ["book", "film", "game"] as const;
export type ShelfKind = (typeof SHELF_KINDS)[number];

export type ShelfEntry = {
  id: number;
  kind: ShelfKind;
  title: string;
  creator: string | null;
  url: string | null;
  note: string | null;
  startedOn: string | null;
  finishedOn: string | null;
  position: number;
};

export const SESSION_TITLE_MAX = 200;

export type ShelfSnapshot = { book?: string; film?: string; game?: string };

/**
 * Fits a title into the essay session limit: a longer title is cut at a grapheme boundary and
 * ends with an ellipsis, so the result never exceeds SESSION_TITLE_MAX UTF-16 units.
 */
export function clipTitle(title: string): string {
  if (title.length <= SESSION_TITLE_MAX) return title;
  let clipped = "";
  for (const { segment } of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(title)) {
    if (clipped.length + segment.length > SESSION_TITLE_MAX - 1) break;
    clipped += segment;
  }
  return `${clipped}\u2026`;
}

/**
 * The entries shown "At the moment": for each kind the first entry without a finish date,
 * in the order given. The result holds plain strings, so it is a copy by value and a later
 * edit of the media log cannot reach a snapshot stored in an essay.
 */
export function snapshotShelf(entries: readonly ShelfEntry[]): ShelfSnapshot {
  const snapshot: ShelfSnapshot = {};
  for (const entry of entries) {
    invariant(SHELF_KINDS.includes(entry.kind), `unknown kind ${String(entry.kind)}`);
    if (entry.finishedOn === null && snapshot[entry.kind] === undefined) {
      snapshot[entry.kind] = clipTitle(entry.title);
    }
  }
  return snapshot;
}
