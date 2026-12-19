import { describe, expect, test } from "bun:test";
import type { EssayUpdate } from "./frontmatter";
import { renderEssay } from "./render";
import { markPassages, resolveUpdates, updateAnchor } from "./updates";

function update(overrides: Partial<EssayUpdate> & { id: string }): EssayUpdate {
  return {
    date: "2026-12-01T00:00:00.000Z",
    type: "judgement",
    previous: "before",
    current: "after",
    reason: "why",
    links: [],
    ...overrides,
  };
}

const BODY = "Intro.\n\n## First claim\n\nText.\n\n## Second claim\n\nMore.\n";

describe("resolveUpdates", () => {
  test("orders by date, then by the order written, without touching the input", async () => {
    const { headings } = await renderEssay(BODY);
    const input = [
      update({ id: "c", date: "2026-12-05T00:00:00.000Z" }),
      update({ id: "a", date: "2026-12-01T00:00:00.000Z" }),
      update({ id: "b", date: "2026-12-01T00:00:00.000Z" }),
    ];
    const { updates } = resolveUpdates(input, headings);
    expect(updates.map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(input.map((item) => item.id)).toEqual(["c", "a", "b"]);
  });

  test("places an update whose section exists and keeps article-level ones unplaced", async () => {
    const { headings } = await renderEssay(BODY);
    const { updates, warnings } = resolveUpdates(
      [update({ id: "a", section: "first-claim" }), update({ id: "b" })],
      headings,
    );
    expect(updates.map((item) => item.placed)).toEqual([true, false]);
    expect(warnings).toEqual([]);
  });

  test("a vanished section falls back to article level with a warning, never a throw", async () => {
    const { headings } = await renderEssay(BODY);
    const { updates, warnings } = resolveUpdates(
      [update({ id: "gone", section: "deleted-heading" })],
      headings,
    );
    expect(updates).toHaveLength(1);
    expect(updates[0]?.placed).toBe(false);
    expect(updates[0]?.section).toBe("deleted-heading");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("gone");
    expect(warnings[0]).toContain("deleted-heading");
  });

  test("no updates is no output", async () => {
    expect(resolveUpdates([], [])).toEqual({ updates: [], warnings: [] });
  });
});

describe("updateAnchor", () => {
  test("can never equal a generated heading id", async () => {
    const { headings } = await renderEssay("## Update_a\n\n## update a\n\n## Update a\n");
    const anchor = updateAnchor("a");
    expect(anchor).toBe("update_a");
    expect(headings.map((heading) => heading.id)).not.toContain(anchor);
    expect(headings.every((heading) => !heading.id.includes("_"))).toBe(true);
  });
});

describe("markPassages", () => {
  test("adds a link after the affected heading and keeps every paragraph", async () => {
    const { html, headings } = await renderEssay(BODY);
    const { updates } = resolveUpdates(
      [update({ id: "a", section: "first-claim", type: "correction" })],
      headings,
    );
    const marked = markPassages(html, updates);
    expect(marked).toContain('<a href="#update_a">');
    expect(marked.indexOf('id="first-claim"')).toBeLessThan(marked.indexOf("#update_a"));
    expect(marked.indexOf("#update_a")).toBeLessThan(marked.indexOf("<p>Text.</p>"));
    expect(marked).toContain("<p>Text.</p>");
    expect(marked).toContain("<p>More.</p>");
    expect(marked.match(/update-mark/g)).toHaveLength(1);
  });

  test("returns the html unchanged when nothing is placed", async () => {
    const { html, headings } = await renderEssay(BODY);
    const { updates } = resolveUpdates([update({ id: "a", section: "nope" })], headings);
    expect(markPassages(html, updates)).toBe(html);
  });

  test("two updates on one heading both get a link", async () => {
    const { html, headings } = await renderEssay(BODY);
    const { updates } = resolveUpdates(
      [
        update({ id: "a", section: "second-claim" }),
        update({ id: "b", section: "second-claim", type: "correction" }),
      ],
      headings,
    );
    const marked = markPassages(html, updates);
    expect(marked).toContain('href="#update_a"');
    expect(marked).toContain('href="#update_b"');
  });

  test("a placed update whose heading is missing from the html trips the invariant", async () => {
    const { headings } = await renderEssay(BODY);
    const { updates } = resolveUpdates([update({ id: "a", section: "first-claim" })], headings);
    expect(() => markPassages("<p>no headings</p>", updates)).toThrow();
  });
});
