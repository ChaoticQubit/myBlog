import { describe, expect, test } from "bun:test";
import {
  type Candidate,
  CursorError,
  hasPage,
  MAX_CANDIDATES,
  MAX_OFFSET,
  normalizeQuery,
  PAGE_SIZE,
  pageOf,
  parseCursor,
  rank,
  snippet,
} from "./rank";

let nextId = 1;

function cand(over: Partial<Candidate> & Pick<Candidate, "method">): Candidate {
  return {
    passageId: nextId++,
    sourceType: "essay",
    sourceId: "a",
    anchor: "",
    url: "/writing/a",
    title: "Title A",
    passage: "Body of a.",
    score: 1,
    publishedOn: null,
    ...over,
  };
}

const everything = () => true;

describe("normalizeQuery", () => {
  test("folds whitespace and controls, keeps code punctuation, and refuses empty", () => {
    expect(normalizeQuery("  C++ \t and\n  c#  ")).toBe("C++ and c#");
    expect(normalizeQuery("a\u0000b\u200bc")).toBe("a b c");
    expect(normalizeQuery("   \n\t ")).toBeNull();
    expect(normalizeQuery("e\u0301")).toBe("\u00e9");
  });
});

describe("parseCursor", () => {
  test("accepts nothing, zero and page multiples up to the bound", () => {
    expect(parseCursor(null)).toBe(0);
    expect(parseCursor("0")).toBe(0);
    expect(parseCursor(String(PAGE_SIZE))).toBe(PAGE_SIZE);
    expect(parseCursor(String(MAX_OFFSET))).toBe(MAX_OFFSET);
  });

  test("refuses anything else", () => {
    for (const bad of [
      "",
      "-10",
      "1.5",
      "5",
      "1e1",
      "0x10",
      " 10",
      "10 ",
      "abc",
      "900000",
      "0010",
    ]) {
      expect(() => parseCursor(bad)).toThrow(CursorError);
    }
    expect(() => parseCursor(String(MAX_OFFSET + PAGE_SIZE))).toThrow(CursorError);
  });
});

describe("rank", () => {
  test("an exact title or project name is first, however the methods order it", () => {
    const hits = rank(
      [
        cand({ method: "fulltext", sourceId: "x", url: "/writing/x", title: "Notes", score: 9 }),
        cand({ method: "semantic", sourceId: "x", url: "/writing/x", title: "Notes", score: 0.9 }),
        cand({
          method: "fuzzy",
          sourceType: "project",
          sourceId: "troupekit",
          url: "/projects/troupekit",
          title: "TroupeKit",
          score: 0.2,
        }),
      ],
      "troupekit",
      everything,
    );
    expect(hits.map((h) => h.url)).toEqual(["/projects/troupekit", "/writing/x"]);
  });

  test("an exact match ignores case, quotes, spacing and accents", () => {
    const c = [
      cand({ method: "fulltext", title: "Other", url: "/writing/o", sourceId: "o" }),
      cand({
        method: "fuzzy",
        title: "Caf\u00e9  Notes",
        url: "/writing/c",
        sourceId: "c",
        score: 0.1,
      }),
    ];
    expect(rank(c, '"cafe notes"', everything)[0]?.url).toBe("/writing/c");
  });

  test("reciprocal rank fusion lets a passage found by two methods beat one found by one", () => {
    const both = { sourceId: "b", url: "/writing/b", title: "B" };
    const hits = rank(
      [
        cand({ method: "fulltext", sourceId: "a", url: "/writing/a", title: "A", score: 5 }),
        cand({ method: "fulltext", passageId: 900, ...both, score: 4 }),
        cand({ method: "semantic", passageId: 900, ...both, score: 0.8 }),
      ],
      "zzz",
      everything,
    );
    expect(hits.map((h) => h.url)).toEqual(["/writing/b", "/writing/a"]);
  });

  test("passages of one essay and its updates collapse to one result with the strongest passage", () => {
    const hits = rank(
      [
        cand({
          method: "fulltext",
          anchor: "intro",
          url: "/writing/a#intro",
          passage: "weak",
          score: 1,
        }),
        cand({
          method: "fulltext",
          sourceType: "update",
          anchor: "u1",
          url: "/writing/a#u1",
          passage: "strong match here",
          score: 9,
        }),
        cand({
          method: "fulltext",
          anchor: "late",
          url: "/writing/a#late",
          passage: "later",
          score: 0.5,
        }),
      ],
      "match",
      everything,
    );
    expect(hits.length).toBe(1);
    expect(hits[0]?.url).toBe("/writing/a#u1");
    expect(hits[0]?.kind).toBe("essay");
    expect(hits[0]?.snippet).toContain("strong match");
  });

  test("two unfinished notes on one page stay two results", () => {
    const hits = rank(
      [
        cand({
          method: "fulltext",
          sourceType: "unfinished",
          sourceId: "n1",
          url: "/unfinished#n1",
          title: "N1",
        }),
        cand({
          method: "fulltext",
          sourceType: "unfinished",
          sourceId: "n2",
          url: "/unfinished#n2",
          title: "N2",
          score: 0.5,
        }),
      ],
      "q",
      everything,
    );
    expect(hits.map((h) => h.url)).toEqual(["/unfinished#n1", "/unfinished#n2"]);
  });

  test("a hit the filter refuses never appears, and never takes a slot", () => {
    const c = [
      cand({ method: "fulltext", sourceId: "gone", url: "/writing/gone", title: "Gone", score: 9 }),
      cand({ method: "fulltext", sourceId: "kept", url: "/writing/kept", title: "Kept", score: 1 }),
    ];
    const hits = rank(c, "gone", (candidate) => candidate.sourceId !== "gone");
    expect(hits.map((h) => h.url)).toEqual(["/writing/kept"]);
  });

  test("a weak semantic-only hit is dropped but the same passage found by words stays", () => {
    const weak = cand({
      method: "semantic",
      sourceId: "w",
      url: "/writing/w",
      title: "W",
      score: 0.1,
    });
    expect(rank([weak], "q", everything)).toEqual([]);
    const both = [weak, { ...weak, method: "fulltext" as const, score: 1 }];
    expect(rank(both, "q", everything).length).toBe(1);
  });

  test("ties break the same way every time, newest then url", () => {
    const c = [
      cand({
        method: "fulltext",
        sourceId: "o",
        url: "/writing/o",
        title: "O",
        publishedOn: "2024-01-01",
        score: 2,
      }),
      cand({
        method: "fulltext",
        sourceId: "n",
        url: "/writing/n",
        title: "N",
        publishedOn: "2026-01-01",
        score: 2,
      }),
    ];
    const first = rank(c, "q", everything).map((h) => h.url);
    expect(first).toEqual(rank([...c].reverse(), "q", everything).map((h) => h.url));
  });

  test("more candidates than the bound trips the assertion", () => {
    const many = Array.from({ length: MAX_CANDIDATES + 1 }, () => cand({ method: "fulltext" }));
    expect(() => rank(many, "q", everything)).toThrow();
  });

  test("an unknown method trips the assertion", () => {
    const bad = { ...cand({ method: "fulltext" }), method: "magic" } as unknown as Candidate;
    expect(() => rank([bad], "q", everything)).toThrow();
  });
});

describe("pages and shelf entries", () => {
  test("both rank under their own kind, and two shelf entries at one address stay two hits", () => {
    const hits = rank(
      [
        cand({ method: "fulltext", sourceType: "shelf", sourceId: "2", url: "/shelf", title: "B" }),
        cand({ method: "fuzzy", sourceType: "shelf", sourceId: "1", url: "/shelf", title: "A" }),
        cand({ method: "fulltext", sourceType: "page", sourceId: "privacy", url: "/privacy" }),
      ],
      "q",
      everything,
    );
    expect(hits.map((hit) => [hit.kind, hit.url, hit.title])).toEqual([
      ["shelf", "/shelf", "A"],
      ["shelf", "/shelf", "B"],
      ["page", "/privacy", "Title A"],
    ]);
  });

  test("only a page with a route has one, and every other kind does", () => {
    expect(hasPage({ sourceType: "page", sourceId: "privacy" })).toBe(true);
    expect(hasPage({ sourceType: "page", sourceId: "colophon" })).toBe(false);
    expect(hasPage({ sourceType: "essay", sourceId: "colophon" })).toBe(true);
  });
});

describe("pageOf", () => {
  const hits = Array.from({ length: 25 }, (_, i) => ({
    kind: "essay" as const,
    title: `T${i}`,
    url: `/writing/${i}`,
    snippet: "s",
    date: null,
  }));

  test("slices one page and names the next cursor only when more remain", () => {
    expect(pageOf(hits, 0)).toMatchObject({ next: String(PAGE_SIZE) });
    expect(pageOf(hits, 0).results.length).toBe(PAGE_SIZE);
    expect(pageOf(hits, 20)).toMatchObject({ next: null });
    expect(pageOf(hits, 20).results.length).toBe(5);
    expect(pageOf(hits, 90)).toEqual({ results: [], next: null });
  });
});

describe("snippet", () => {
  test("centres on the first matching word and stays bounded", () => {
    const text = `${"filler ".repeat(80)}the needle sits here ${"tail ".repeat(80)}`;
    const out = snippet(text, "needle");
    expect(out).toContain("needle");
    expect(out.length).toBeLessThanOrEqual(260);
    expect(out.startsWith("\u2026")).toBe(true);
    expect(out.endsWith("\u2026")).toBe(true);
  });

  test("starts at the beginning when nothing matches and collapses whitespace", () => {
    expect(snippet("one\n\n  two   three", "zzz")).toBe("one two three");
  });
});
