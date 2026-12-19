import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  allFilters,
  buildIndex,
  type Entry,
  filterEntries,
  filterPath,
  filterSegments,
  parseFilter,
  topicSlug,
  WritingIndex,
} from "./writing-index";

const ENTRIES: Entry[] = [
  { slug: "a", title: "A", summary: "sa", date: "2026-12-12", tags: ["Agents", "Rust"] },
  { slug: "b", title: "B", summary: "sb", date: "2026-03-01", tags: ["Docs"] },
  { slug: "c", title: "C", summary: "sc", date: "2025-06-14", tags: ["Agents"] },
  { slug: "d", title: "D", summary: "sd", tags: ["Docs"] },
];

describe("topicSlug", () => {
  test("a tag that is already a slug is its own slug", () => {
    expect(topicSlug("Agents")).toBe("agents");
    expect(topicSlug("  rust-lang ")).toBe("rust-lang");
  });

  test("any other tag gets a cleaned prefix and an 8 hex suffix", () => {
    expect(topicSlug("Agents & Rust")).toMatch(/^agents-rust-[0-9a-f]{8}$/);
    expect(topicSlug("C++")).toMatch(/^c-[0-9a-f]{8}$/);
    expect(topicSlug("日本語")).toMatch(/^t-[0-9a-f]{8}$/);
    expect(topicSlug("!!!")).toMatch(/^t-[0-9a-f]{8}$/);
  });

  test("the slug depends on the tag alone and merges normalized equals", () => {
    expect(topicSlug("日本語")).toBe(topicSlug(" 日本語 "));
    expect(topicSlug("Ｒｕｓｔ")).toBe("rust");
    expect(topicSlug("C++")).not.toBe(topicSlug("C"));
    expect(topicSlug("A B")).not.toBe(topicSlug("a-b"));
  });
});

describe("buildIndex", () => {
  test("lists topics and years, newest year first", () => {
    const index = buildIndex(ENTRIES);
    expect(index.years).toEqual(["2026", "2025"]);
    expect(index.topics.map((t) => [t.slug, t.count])).toEqual([
      ["agents", 2],
      ["docs", 2],
      ["rust", 1],
    ]);
  });

  test("a tag with no ASCII letter and two tags that clean alike all index", () => {
    const odd: Entry[] = [
      { slug: "x", title: "X", summary: "", date: "2026-01-01", tags: ["日本語"] },
      { slug: "y", title: "Y", summary: "", date: "2026-01-02", tags: ["C++", "C", "c"] },
    ];
    const index = buildIndex(odd);
    expect(index.topics.map((t) => t.label).sort()).toEqual(["C", "C++", "日本語"]);
    expect(new Set(index.topics.map((t) => t.slug)).size).toBe(3);
    expect(index.topics.every((t) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(t.slug))).toBe(true);
    expect(index.topics.find((t) => t.label === "C")?.count).toBe(1);
  });

  test("the index and its filters render for those tags without throwing", () => {
    const odd: Entry[] = [
      { slug: "x", title: "X", summary: "", date: "2026-01-01", tags: ["日本語"] },
      { slug: "y", title: "Y", summary: "", date: "2026-01-02", tags: ["C++", "C"] },
    ];
    expect(() => renderToStaticMarkup(<WritingIndex entries={odd} filter={{}} />)).not.toThrow();
    for (const filter of allFilters(odd)) {
      expect(filterEntries(odd, filter).length).toBeGreaterThan(0);
      expect(() =>
        renderToStaticMarkup(<WritingIndex entries={odd} filter={filter} />),
      ).not.toThrow();
    }
    expect(filterEntries(odd, { topic: topicSlug("C++") }).map((e) => e.slug)).toEqual(["y"]);
  });

  test("refuses a tag that spells the slug of a different tag", () => {
    const hashed = topicSlug("C++");
    const clash: Entry[] = [{ slug: "x", title: "X", summary: "", tags: ["C++", hashed] }];
    expect(() => buildIndex(clash)).toThrow(/same topic slug/);
  });
});

describe("filters", () => {
  test("filter by topic, year, and both", () => {
    expect(filterEntries(ENTRIES, { topic: "agents" }).map((e) => e.slug)).toEqual(["a", "c"]);
    expect(filterEntries(ENTRIES, { year: "2026" }).map((e) => e.slug)).toEqual(["a", "b"]);
    expect(filterEntries(ENTRIES, { topic: "agents", year: "2025" }).map((e) => e.slug)).toEqual([
      "c",
    ]);
  });

  test("path and segments round trip through parseFilter", () => {
    const filter = { topic: "agents", year: "2026" };
    expect(filterPath(filter)).toBe("/writing/by/topic/agents/year/2026");
    expect(parseFilter(filterSegments(filter))).toEqual(filter);
    expect(filterPath({})).toBe("/writing");
  });

  test("parseFilter rejects anything that is not a filter", () => {
    expect(parseFilter([])).toBeUndefined();
    expect(parseFilter(["year", "26"])).toBeUndefined();
    expect(parseFilter(["topic", "a", "topic", "b"])).toBeUndefined();
    expect(parseFilter(["year", "2026", "topic", "a"])).toBeUndefined();
    expect(parseFilter(["x", "y"])).toBeUndefined();
  });

  test("allFilters lists only filters that have at least one essay", () => {
    const paths = allFilters(ENTRIES).map(filterPath);
    expect(paths).toContain("/writing/by/topic/agents/year/2025");
    expect(paths).toContain("/writing/by/year/2026");
    expect(paths).not.toContain("/writing/by/topic/rust/year/2025");
    expect(paths).not.toContain("/writing");
    for (const filter of allFilters(ENTRIES)) {
      expect(filterEntries(ENTRIES, filter).length).toBeGreaterThan(0);
    }
  });
});

describe("WritingIndex", () => {
  const markup = (filter = {}) =>
    renderToStaticMarkup(<WritingIndex entries={ENTRIES} filter={filter} />);

  test("groups by year, newest first, with undated last", () => {
    const html = markup();
    const order = ["2026", "2025", "Undated"].map((label) => html.indexOf(`>${label}</h2>`));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((x, y) => x - y));
  });

  test("a filter marks its link current and hides the other years", () => {
    const html = markup({ topic: "agents", year: "2025" });
    expect(html).toContain('aria-current="true"');
    expect(html).not.toContain(">2026</h2>");
    expect(html).toContain('href="/writing/by/topic/agents"');
  });

  test("a year link keeps the topic only when that pair has essays", () => {
    const html = markup({ topic: "rust" });
    expect(html).toContain('href="/writing/by/topic/rust/year/2026"');
    expect(html).toContain('href="/writing/by/year/2025"');
  });
});
