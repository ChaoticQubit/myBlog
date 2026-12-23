import { describe, expect, test } from "bun:test";
import {
  formatDay,
  type Hit,
  initialSearch,
  parseBody,
  type SearchState,
  searchReducer,
  searchUrl,
  stepIndex,
} from "./SearchDialog";

const hit: Hit = {
  kind: "essay",
  title: "A sample essay",
  url: "/writing/a-sample-essay",
  snippet: "Sample text",
  date: "2026-03-04",
};

describe("searchUrl", () => {
  test("encodes the query and adds a cursor only when given", () => {
    expect(searchUrl("a b&c")).toBe("/api/search?q=a%20b%26c");
    expect(searchUrl("x", "10")).toBe("/api/search?q=x&cursor=10");
  });

  test("an empty, oversized or padded query is a bug of the caller", () => {
    expect(() => searchUrl("")).toThrow();
    expect(() => searchUrl("a".repeat(201))).toThrow();
    expect(() => searchUrl(" a")).toThrow();
    expect(searchUrl("a".repeat(200))).toContain("q=");
  });

  test("a cursor that is not a whole number is refused", () => {
    expect(() => searchUrl("a", "-1")).toThrow();
    expect(() => searchUrl("a", "ten")).toThrow();
  });
});

describe("parseBody", () => {
  test("accepts a page and a shelf entry", () => {
    const results = [
      { ...hit, kind: "page", url: "/privacy" },
      { ...hit, kind: "shelf", url: "/shelf" },
    ];
    expect(parseBody({ mode: "keyword", results, next: null })?.results).toHaveLength(2);
  });

  test("accepts the shape of /api/search", () => {
    expect(parseBody({ mode: "hybrid", results: [hit], next: "10" })).toEqual({
      mode: "hybrid",
      results: [hit],
      next: "10",
    });
    expect(parseBody({ mode: "keyword", results: [], next: null })?.mode).toBe("keyword");
    expect(parseBody({ mode: "keyword", results: [{ ...hit, date: null }], next: null })).not.toBe(
      null,
    );
  });

  test("refuses every other shape", () => {
    const bad: unknown[] = [
      null,
      "x",
      [],
      { error: "unavailable" },
      { mode: "other", results: [], next: null },
      { mode: "hybrid", results: {}, next: null },
      { mode: "hybrid", results: [], next: 10 },
      { mode: "hybrid", results: [{ ...hit, kind: "fact" }], next: null },
      { mode: "hybrid", results: [{ ...hit, title: 3 }], next: null },
      { mode: "hybrid", results: [{ ...hit, date: 3 }], next: null },
      { mode: "hybrid", results: [{ ...hit, url: "https://elsewhere.test/" }], next: null },
      { mode: "hybrid", results: [{ ...hit, url: "//elsewhere.test/" }], next: null },
      { mode: "hybrid", results: [{ ...hit, url: "javascript:alert(1)" }], next: null },
    ];
    for (const body of bad) expect(parseBody(body), JSON.stringify(body)).toBe(null);
  });
});

describe("searchReducer", () => {
  const loaded = (query: string, next: string | null = null): SearchState =>
    searchReducer(searchReducer(initialSearch, { type: "start", query }), {
      type: "loaded",
      query,
      append: false,
      body: { mode: "hybrid", results: [{ ...hit, kind: "essay" }], next },
    });

  test("starts idle and a blank query returns to idle", () => {
    expect(initialSearch.phase).toBe("idle");
    expect(searchReducer(loaded("a"), { type: "clear" })).toEqual(initialSearch);
  });

  test("a new query clears old results and waits", () => {
    const next = searchReducer(loaded("a"), { type: "start", query: "ab" });
    expect(next).toMatchObject({ phase: "loading", query: "ab", hits: [], next: null });
  });

  test("an answer for an older query is ignored", () => {
    const waiting = searchReducer(loaded("a"), { type: "start", query: "ab" });
    const stale = searchReducer(waiting, {
      type: "loaded",
      query: "a",
      append: false,
      body: { mode: "keyword", results: [hit], next: null },
    });
    expect(stale).toBe(waiting);
    expect(searchReducer(waiting, { type: "failed", query: "a", append: false })).toBe(waiting);
  });

  test("the keyword mode and the cursor are kept", () => {
    const state = searchReducer(searchReducer(initialSearch, { type: "start", query: "q" }), {
      type: "loaded",
      query: "q",
      append: false,
      body: { mode: "keyword", results: [], next: "10" },
    });
    expect(state).toMatchObject({ phase: "ready", mode: "keyword", next: "10" });
  });

  test("more results are appended and a failed page keeps the ones shown", () => {
    const first = loaded("a", "10");
    const more = searchReducer(first, { type: "more" });
    expect(more.loadingMore).toBe(true);
    const appended = searchReducer(more, {
      type: "loaded",
      query: "a",
      append: true,
      body: { mode: "hybrid", results: [{ ...hit, url: "/writing/b" }], next: null },
    });
    expect(appended.hits.map((h) => h.url)).toEqual(["/writing/a-sample-essay", "/writing/b"]);
    expect(appended).toMatchObject({ next: null, loadingMore: false });
    const failed = searchReducer(more, { type: "failed", query: "a", append: true });
    expect(failed).toMatchObject({ phase: "ready", moreFailed: true, loadingMore: false });
    expect(failed.hits).toHaveLength(1);
  });

  test("a failure of the first page is an error state", () => {
    const state = searchReducer(searchReducer(initialSearch, { type: "start", query: "q" }), {
      type: "failed",
      query: "q",
      append: false,
    });
    expect(state).toMatchObject({ phase: "error", query: "q", hits: [] });
  });

  test("appending to anything but shown results is a bug", () => {
    expect(() =>
      searchReducer(searchReducer(initialSearch, { type: "start", query: "q" }), {
        type: "loaded",
        query: "q",
        append: true,
        body: { mode: "hybrid", results: [], next: null },
      }),
    ).toThrow();
    expect(() => searchReducer(loaded("a", null), { type: "more" })).toThrow();
  });
});

describe("stepIndex", () => {
  test("arrows walk from the field through the results and stop at the ends", () => {
    expect(stepIndex(-1, 3, "ArrowDown")).toBe(0);
    expect(stepIndex(0, 3, "ArrowDown")).toBe(1);
    expect(stepIndex(2, 3, "ArrowDown")).toBe(2);
    expect(stepIndex(0, 3, "ArrowUp")).toBe(-1);
    expect(stepIndex(-1, 3, "ArrowUp")).toBe(-1);
    expect(stepIndex(-1, 0, "ArrowDown")).toBe(-1);
  });

  test("an index outside the list is a bug", () => {
    expect(() => stepIndex(3, 3, "ArrowDown")).toThrow();
    expect(() => stepIndex(-2, 3, "ArrowDown")).toThrow();
    expect(() => stepIndex(0, -1, "ArrowDown")).toThrow();
  });
});

describe("formatDay", () => {
  test("writes a calendar day and refuses to guess at anything else", () => {
    expect(formatDay("2026-03-04")).toBe("4 Mar 2026");
    expect(formatDay("2026-13-40")).toBe(null);
    expect(formatDay("yesterday")).toBe(null);
    expect(formatDay(null)).toBe(null);
  });
});
