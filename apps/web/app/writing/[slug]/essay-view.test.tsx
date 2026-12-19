import { describe, expect, test } from "bun:test";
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
  const { html } = await renderEssay(body);
  return renderToStaticMarkup(<EssayView front={front} html={html} />);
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
