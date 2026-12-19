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
  test("lowercases and joins words", () => {
    expect(topicSlug("Agents & Rust")).toBe("agents-rust");
  });

  test("refuses a tag with no letter or digit", () => {
    expect(() => topicSlug("!!!")).toThrow();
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

  test("refuses two tags that share one slug", () => {
    const clash: Entry[] = [{ slug: "x", title: "X", summary: "", tags: ["A B", "a-b"] }];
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
