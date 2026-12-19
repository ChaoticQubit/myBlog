import { describe, expect, test } from "bun:test";
import { type ShelfEntry, snapshotShelf } from "./shelf";

function entry(over: Partial<ShelfEntry>): ShelfEntry {
  return {
    id: 1,
    kind: "book",
    title: "A",
    creator: null,
    url: null,
    note: null,
    startedOn: null,
    finishedOn: null,
    position: 0,
    ...over,
  };
}

describe("snapshotShelf", () => {
  test("takes the first unfinished entry of each kind in the given order", () => {
    const snapshot = snapshotShelf([
      entry({ id: 1, kind: "film", title: "Finished film", finishedOn: "2026-01-01" }),
      entry({ id: 2, kind: "film", title: "Current film" }),
      entry({ id: 3, kind: "book", title: "Current book" }),
      entry({ id: 4, kind: "book", title: "Second book" }),
    ]);
    expect(snapshot).toEqual({ film: "Current film", book: "Current book" });
  });

  test("a kind with no unfinished entry is absent", () => {
    expect(snapshotShelf([entry({ finishedOn: "2026-01-01" })])).toEqual({});
  });

  test("holds copies: later edits to the entries never change a snapshot", () => {
    const entries = [entry({ title: "Before" })];
    const snapshot = snapshotShelf(entries);
    const frozen = JSON.stringify(snapshot);
    const first = entries[0] as ShelfEntry;
    first.title = "After";
    entries.length = 0;
    expect(JSON.stringify(snapshot)).toBe(frozen);
    expect(Object.values(snapshot).every((value) => typeof value === "string")).toBe(true);
  });

  test("an entry of an unknown kind trips the invariant", () => {
    expect(() => snapshotShelf([entry({ kind: "song" as never })])).toThrow("unknown kind");
  });
});
