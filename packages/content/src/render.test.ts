import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pinUrl } from "./pin";
import { MAX_SOURCE_CHARS, parseFrontMatter, renderEssay, slugify } from "./render";

const FIXTURE = join(import.meta.dir, "../../../fixtures/essays/where-does-an-agent-wake-up.md");
const SPEC_URL =
  "https://github.com/ChaoticQubit/troupekit/blob/530398b55ea0a82d34f536fed7d9ca768bbbf490/crates/troupekit/examples/kill_resume.rs#L180-L186";

const VALID = `---
title: "T"
slug: "t"
summary: "S"
---

body
`;

describe("renderEssay", () => {
  test("renders paragraphs, emphasis and code", () => {
    const { html } = renderEssay("Hello *world* and `code`.");
    expect(html).toBe("<p>Hello <em>world</em> and <code>code</code>.</p>");
  });

  test("removes raw html and scripts", () => {
    const { html } = renderEssay(
      "Hi <script>alert(1)</script> <b onclick=x>b</b>\n\n<div>raw</div>",
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("<div");
  });

  test("drops event handler attributes from images", () => {
    const { html } = renderEssay('<img src=x onerror="alert(1)">\n\n![a](https://e.com/a.png)');
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("<img");
  });

  test("drops javascript and data link targets", () => {
    const { html } = renderEssay(
      "[a](javascript:alert(1)) [b](data:text/html;base64,AA) [c](https://e.com)",
    );
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:");
    expect(html).toContain('href="https://e.com"');
  });

  test("drops obfuscated javascript link targets", () => {
    const { html } = renderEssay("[a](JaVaScRiPt:alert(1)) [b](&#106;avascript:alert(1))");
    expect(html.toLowerCase()).not.toContain("javascript");
  });

  test("keeps footnote references and back references linked by id", () => {
    const { html, footnotes } = renderEssay("Claim.[^a]\n\n[^a]: The note.");
    const ref = /href="#(user-content-fn-a)"/.exec(html);
    expect(ref).not.toBeNull();
    expect(html).toContain('id="user-content-fn-a"');
    expect(html).toContain('id="user-content-fnref-a"');
    expect(html).toContain('href="#user-content-fnref-a"');
    expect(html).toContain("data-footnote-ref");
    expect(html).toContain("data-footnotes");
    expect(footnotes).toEqual(["The note."]);
  });

  test("gives duplicate headings distinct ids", () => {
    const { html } = renderEssay("## Same\n\n## Same\n\n## Same");
    const ids = [...html.matchAll(/<h2 id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(["same", "same-2", "same-3"]);
  });

  test("does not reuse the footnote label id for a heading", () => {
    const { html } = renderEssay("x[^a]\n\n## Footnote label\n\n[^a]: n");
    expect(html.match(/id="footnote-label"/g)).toHaveLength(1);
    expect(html).toContain('id="footnote-label-2"');
  });

  test("keeps heading ids stable between runs", () => {
    const source = "# A b\n\n## A b";
    expect(renderEssay(source).html).toBe(renderEssay(source).html);
  });

  test("handles Unicode text and headings", () => {
    const { html } = renderEssay("## Dónde despierta?\n\n日本語の文章 and emoji \u{1F600}.");
    expect(html).toContain('id="dónde-despierta"');
    expect(html).toContain("日本語の文章");
    expect(html).toContain("\u{1F600}");
  });

  test("makes code blocks focusable so they scroll by keyboard", () => {
    expect(renderEssay("```rs\nlet x = 1;\n```").html).toContain('<pre tabindex="0">');
  });

  test("escapes angle brackets in text", () => {
    expect(renderEssay("a &lt;script&gt; b").html).toBe("<p>a &#x3C;script> b</p>");
  });

  test("renders tables with alignment and no style attribute", () => {
    const { html } = renderEssay("| a | b |\n|:-|-:|\n| 1 | 2 |");
    expect(html).toContain("<table>");
    expect(html).not.toContain("style=");
  });

  test("rejects oversized input", () => {
    expect(() => renderEssay("a".repeat(MAX_SOURCE_CHARS + 1))).toThrow("exceeds");
  });
});

describe("slugify", () => {
  test("joins words and falls back for empty text", () => {
    expect(slugify("  Hello, World!  ")).toBe("hello-world");
    expect(slugify("!!!")).toBe("section");
  });
});

describe("parseFrontMatter", () => {
  test("parses the fixture and its primary pin url", () => {
    const { front, body } = parseFrontMatter(readFileSync(FIXTURE, "utf8"));
    expect(front.title).toBe("Where does an agent wake up?");
    expect(front.slug).toBe("where-does-an-agent-wake-up");
    expect(front.tags).toEqual(["agents", "rust", "durability"]);
    expect(front.status).toBe("draft");
    expect(front.projects).toEqual(["troupekit"]);
    expect(front.session.book).toBe("The Dispossessed");
    expect(front.session.film).toBe("After Yang");
    expect(front.unknownKeys).toEqual([]);
    const primary = front.session.sources.find((source) => source.primary);
    expect(primary).toBeDefined();
    if (primary) expect(pinUrl(primary)).toBe(SPEC_URL);
    expect(body).toContain("Sample essay");
    expect(body).not.toContain("slug:");
  });

  test("lists unknown keys instead of dropping them", () => {
    const source = VALID.replace("---\n\nbody", "mood: odd\nsession:\n  weather: wet\n---\n\nbody");
    expect(parseFrontMatter(source).front.unknownKeys).toEqual(["mood", "session.weather"]);
  });

  test("names the field of an invalid value", () => {
    expect(() => parseFrontMatter(VALID.replace('slug: "t"', 'slug: "Bad Slug"'))).toThrow("slug");
    expect(() => parseFrontMatter(VALID.replace('title: "T"\n', ""))).toThrow("title");
    expect(() =>
      parseFrontMatter(VALID.replace("---\n\nbody", "status: gone\n---\n\nbody")),
    ).toThrow("status");
  });

  test("names the source and pin field of a bad pin", () => {
    const bad = VALID.replace(
      "---\n\nbody",
      "session:\n  sources:\n    - id: a\n      repository: o/r\n      commit: abc\n      path: a.rs\n      label: l\n---\n\nbody",
    );
    expect(() => parseFrontMatter(bad)).toThrow("session.sources[0]");
    expect(() => parseFrontMatter(bad)).toThrow("pin.commit");
  });

  test("rejects malformed YAML", () => {
    expect(() => parseFrontMatter("---\ntitle: [unclosed\n---\n\nbody")).toThrow("not valid YAML");
  });

  test("rejects duplicate keys and missing front matter", () => {
    expect(() => parseFrontMatter(VALID.replace('slug: "t"', 'slug: "t"\nslug: "u"'))).toThrow();
    expect(() => parseFrontMatter("no front matter")).toThrow("missing");
  });

  test("rejects oversized input", () => {
    expect(() => parseFrontMatter(`${VALID}${"a".repeat(MAX_SOURCE_CHARS)}`)).toThrow("exceeds");
  });

  test("rejects an alias bomb", () => {
    const refs = Array.from({ length: 30 }, () => "*a").join(", ");
    const bomb = `---\ntitle: &a "x"\nslug: t\nsummary: s\ntags: [${refs}]\n---\n\nbody`;
    expect(() => parseFrontMatter(bomb)).toThrow();
  });

  test("handles CRLF line endings and a byte order mark", () => {
    const { front } = parseFrontMatter(`\uFEFF${VALID.replaceAll("\n", "\r\n")}`);
    expect(front.slug).toBe("t");
  });
});

describe("essay footnotes do not read the homepage order", () => {
  const SOURCE = "A.[^a] B.[^b]\n\n[^a]: First.\n\n[^b]: Second.";

  test("renderEssay takes the Markdown alone", () => {
    expect(renderEssay.length).toBe(1);
  });

  test("render.ts imports nothing from the ui package or the numbering module", () => {
    const source = readFileSync(join(import.meta.dir, "render.ts"), "utf8");
    expect(source).not.toMatch(/@myblog\/ui/);
    expect(source).not.toMatch(/numbering/);
  });

  test("footnotes keep their own order across renders", () => {
    const first = renderEssay(SOURCE);
    const second = renderEssay(SOURCE);
    expect(second).toEqual(first);
    expect(first.footnotes).toEqual(["First.", "Second."]);
  });
});
