import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontMatter } from "@myblog/content/frontmatter";
import { renderEssay } from "@myblog/content/render";
import { renderToStaticMarkup } from "react-dom/server";
import { EssayView } from "./essay-view";

const FIXTURE = join(
  import.meta.dir,
  "../../../../../fixtures/essays/where-does-an-agent-wake-up.md",
);

const PERSONAL = `---
title: "A year of small walks"
slug: a-year-of-small-walks
summary: "What I noticed when I stopped timing them."
tags: [life]
status: published
date: 2026-11-02
---

I started walking without a watch.[^watch]

## What changed

Not much, and a lot.

[^watch]: A watch makes a walk into a task.
`;

async function page(source: string): Promise<string> {
  const { front, body } = parseFrontMatter(source);
  const { html, headings } = await renderEssay(body);
  return renderToStaticMarkup(<EssayView front={front} html={html} headings={headings} />);
}

describe("A17: a personal essay with no code, pins or media", () => {
  test("has no sidebar, no jump link, no toggle and no shelf labels", async () => {
    const html = await page(PERSONAL);
    expect(html).not.toContain("<aside");
    expect(html).not.toContain("Saved with this essay");
    expect(html).not.toContain("Sources and session");
    expect(html).not.toContain("Just the essay");
    expect(html).not.toContain("Book on the shelf");
    expect(html).not.toContain("Film on the shelf");
    expect(html).not.toContain("Game on the shelf");
    expect(html).not.toContain("Pinned source");
    expect(html).not.toContain("github.com");
    expect(html).not.toContain("<dt></dt>");
    expect(html).not.toContain("<dd></dd>");
    expect(html).toContain("reading-solo");
  });

  test("reads cleanly: title, summary, date, body and a working footnote", async () => {
    const html = await page(PERSONAL);
    expect(html).toContain("A year of small walks");
    expect(html).toContain("What I noticed when I stopped timing them.");
    expect(html).toContain('<time dateTime="2026-11-02">Nov 2, 2026</time>');
    expect(html.indexOf("reading-date")).toBeGreaterThan(html.indexOf("reading-title"));
    expect(html.indexOf("reading-date")).toBeLessThan(html.indexOf("reading-summary"));
    expect(html).toContain('href="#user-content-fn-watch"');
    expect(html).toContain('id="user-content-fn-watch"');
    expect(html).toContain('href="#user-content-fnref-watch"');
    expect(html).toContain("A watch makes a walk into a task.");
    expect(html).not.toContain("<pre");
  });

  test("an essay with a margin keeps the formatted date above the summary", async () => {
    const html = await page(PERSONAL.replace("title:", "projects: [demo]\ntitle:"));
    expect(html).toContain("Nov 2, 2026</time>");
    expect(html.indexOf("reading-date")).toBeLessThan(html.indexOf("reading-summary"));
  });

  test("a project alone is enough to show the margin, and shows no pin", async () => {
    const html = await page(
      PERSONAL.replace("tags: [life]", "tags: [life]\nprojects: [troupekit]"),
    );
    expect(html).toContain("<aside");
    expect(html).toContain("troupekit");
    expect(html).not.toContain("Pinned source");
    expect(html).not.toContain("on the shelf");
    expect(html).not.toContain("<dt></dt>");
  });
});

describe("a note on the session", () => {
  test("a note alone shows the margin with the note text", async () => {
    const html = await page(
      PERSONAL.replace("tags: [life]", 'tags: [life]\nsession:\n  note: "Written on a train."'),
    );
    expect(html).toContain("<aside");
    expect(html).toContain("Written on a train.");
  });
});

describe("a pinned essay", () => {
  test("shows the margin with the exact pin, commit and shelf values", async () => {
    const html = await page(readFileSync(FIXTURE, "utf8"));
    expect(html).toContain("<aside");
    expect(html).toContain("Sources and session");
    expect(html).toContain("#L180-L186");
    expect(html).toContain("/commit/530398b55ea0a82d34f536fed7d9ca768bbbf490");
    expect(html).toContain("Book on the shelf");
    expect(html).toContain("The Dispossessed");
    expect(html).toContain("Film on the shelf");
    expect(html).not.toContain("Game on the shelf");
    expect(html).not.toContain("style=");
  });

  test("every id in the page is unique, whatever the headings say", async () => {
    const source = readFileSync(FIXTURE, "utf8").replace(
      "## A question for the boundary",
      "## Session\n\n## Essay\n\n## Sources\n\n## Session heading",
    );
    const html = await page(source);
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(html.match(/id="session"/g)).toHaveLength(1);
    expect(html.match(/id="essay"/g)).toHaveLength(1);
    expect(html.match(/id="session-heading"/g)).toHaveLength(1);
  });
});

const UPDATES = `updates:
  - id: later-view
    date: 2026-11-20
    section: what-changed
    type: judgement
    previous: "Walking without a watch is always better."
    current: "It helps only when the route is familiar."
    reason: "A month of unfamiliar routes."
    links: ["https://example.com/notes"]
  - id: typo-fix
    date: 2026-11-05
    type: correction
    previous: "I said ten minutes."
    current: "It was twenty minutes."
    reason: "I misread my own note."
  - id: gone
    date: 2026-11-25
    section: deleted-heading
    type: correction
    previous: "Old claim."
    current: "New claim."
    reason: "The section was rewritten."
`;

describe("changes of mind", () => {
  const withUpdates = PERSONAL.replace("tags: [life]", `tags: [life]\n${UPDATES.trimEnd()}`);

  test("an essay with no updates shows no notice and no history", async () => {
    const html = await page(PERSONAL);
    expect(html).not.toContain("update-notice");
    expect(html).not.toContain("Changes of mind");
    expect(html).not.toContain("update-mark");
  });

  test("shows a notice under the summary and the history after the essay", async () => {
    const spy = spyOn(console, "warn").mockImplementation(() => {});
    const html = await page(withUpdates);
    spy.mockRestore();
    expect(html).toContain("Changed since publication: 3 updates");
    expect(html).toContain('<time dateTime="2026-11-25">Nov 25, 2026</time>');
    expect(html.indexOf("update-notice")).toBeGreaterThan(html.indexOf("reading-summary"));
    expect(html.indexOf("update-notice")).toBeLessThan(html.indexOf("reading-body"));
    expect(html.indexOf('id="changes_of_mind"')).toBeGreaterThan(html.indexOf("reading-body"));
    expect(html).toContain('href="#changes_of_mind"');
  });

  test("lists the history oldest first with correction and judgement labels", async () => {
    const spy = spyOn(console, "warn").mockImplementation(() => {});
    const html = await page(withUpdates);
    spy.mockRestore();
    const order = ["update_typo-fix", "update_later-view", "update_gone"].map((id) =>
      html.indexOf(`id="${id}"`),
    );
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain('data-update-type="correction"');
    expect(html).toContain('data-update-type="judgement"');
    expect(html).toContain("What I thought then");
    expect(html).toContain("What I think now");
    expect(html).toContain("What the essay said");
    expect(html).toContain("Walking without a watch is always better.");
    expect(html).toContain("It helps only when the route is familiar.");
    expect(html).toContain('href="https://example.com/notes"');
  });

  test("links the affected passage both ways and keeps the original paragraph", async () => {
    const spy = spyOn(console, "warn").mockImplementation(() => {});
    const html = await page(withUpdates);
    spy.mockRestore();
    expect(html).toContain('<a href="#update_later-view">');
    expect(html).toContain('href="#what-changed"');
    expect(html).toContain("Back to the passage: What changed");
    expect(html).toContain("<p>Not much, and a lot.</p>");
    expect(html.indexOf('id="what-changed"')).toBeLessThan(html.indexOf("#update_later-view"));
    expect(html.indexOf("#update_later-view")).toBeLessThan(html.indexOf("Not much, and a lot."));
  });

  test("a vanished section falls back to article level, warns and still renders", async () => {
    const warnings: string[] = [];
    const spy = spyOn(console, "warn").mockImplementation((message: string) => {
      warnings.push(message);
    });
    const html = await page(withUpdates);
    spy.mockRestore();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("deleted-heading");
    expect(html).toContain('id="update_gone"');
    expect(html).toContain("About the essay as a whole.");
    expect(html).not.toContain('href="#deleted-heading"');
  });

  test("ids stay unique, and no script or inline style is emitted", async () => {
    const spy = spyOn(console, "warn").mockImplementation(() => {});
    const html = await page(
      withUpdates.replace("## What changed", "## Update later view\n\n## What changed"),
    );
    spy.mockRestore();
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("style=");
  });
});
