import { describe, expect, test } from "bun:test";
import { SESSION_TITLE_MAX, type ShelfEntry, snapshotShelf } from "./shelf";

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

  test("a long title is clipped at a grapheme boundary with an ellipsis and blocks nothing", () => {
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    const long = `${"a".repeat(SESSION_TITLE_MAX - 3)}${family}${family}`;
    const snapshot = snapshotShelf([
      entry({ id: 1, kind: "book", title: long }),
      entry({ id: 2, kind: "film", title: "Short film" }),
    ]);
    const book = snapshot.book as string;
    expect(book.length).toBeLessThanOrEqual(SESSION_TITLE_MAX);
    expect(book.endsWith("\u2026")).toBe(true);
    expect(book.isWellFormed()).toBe(true);
    expect(book).toBe(`${"a".repeat(SESSION_TITLE_MAX - 3)}\u2026`);
    expect(snapshot.film).toBe("Short film");
  });

  test("a title at the limit is kept whole", () => {
    const exact = "b".repeat(SESSION_TITLE_MAX);
    expect(snapshotShelf([entry({ title: exact })]).book).toBe(exact);
  });
});
