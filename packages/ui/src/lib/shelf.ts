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

export type ShelfSnapshot = { book?: string; film?: string; game?: string };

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
      snapshot[entry.kind] = `${entry.title}`;
    }
  }
  return snapshot;
}
