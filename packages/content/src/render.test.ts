import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_SOURCE_CHARS } from "./frontmatter";
import {
  MAX_RENDERED_CHARS,
  MAX_TABLE_CELLS,
  RESERVED_IDS,
  RenderError,
  renderEssay,
  slugify,
} from "./render";

describe("renderEssay", () => {
  test("renders paragraphs, emphasis and code", async () => {
    const { html } = await renderEssay("Hello *world* and `code`.");
    expect(html).toBe("<p>Hello <em>world</em> and <code>code</code>.</p>");
  });

  test("removes raw html and scripts", async () => {
    const { html } = await renderEssay(
      "Hi <script>alert(1)</script> <b onclick=x>b</b>\n\n<div>raw</div>",
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("<div");
  });

  test("drops event handler attributes from images", async () => {
    const { html } = await renderEssay(
      '<img src=x onerror="alert(1)">\n\n![a](https://e.com/a.png)',
    );
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("<img");
  });

  test("drops javascript and data link targets", async () => {
    const { html } = await renderEssay(
      "[a](javascript:alert(1)) [b](data:text/html;base64,AA) [c](https://e.com)",
    );
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:");
    expect(html).toContain('href="https://e.com"');
  });

  test("drops obfuscated javascript link targets", async () => {
    const { html } = await renderEssay("[a](JaVaScRiPt:alert(1)) [b](&#106;avascript:alert(1))");
    expect(html.toLowerCase()).not.toContain("javascript");
  });

  test("keeps footnote references and back references linked by id", async () => {
    const { html, footnotes } = await renderEssay("Claim.[^a]\n\n[^a]: The note.");
    const ref = /href="#(user-content-fn-a)"/.exec(html);
    expect(ref).not.toBeNull();
    expect(html).toContain('id="user-content-fn-a"');
    expect(html).toContain('id="user-content-fnref-a"');
    expect(html).toContain('href="#user-content-fnref-a"');
    expect(html).toContain("data-footnote-ref");
    expect(html).toContain("data-footnotes");
    expect(footnotes).toEqual(["The note."]);
  });

  test("gives duplicate headings distinct ids", async () => {
    const { html } = await renderEssay("## Same\n\n## Same\n\n## Same");
    const ids = [...html.matchAll(/<h2 id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(["same", "same-2", "same-3"]);
  });

  test("does not reuse the footnote label id for a heading", async () => {
    const { html } = await renderEssay("x[^a]\n\n## Footnote label\n\n[^a]: n");
    expect(html.match(/id="footnote-label"/g)).toHaveLength(1);
    expect(html).toContain('id="footnote-label-2"');
  });

  test("keeps heading ids stable between runs", async () => {
    const source = "# A b\n\n## A b";
    expect((await renderEssay(source)).html).toBe((await renderEssay(source)).html);
  });

  test("handles Unicode text and headings", async () => {
    const { html } = await renderEssay("## Dónde despierta?\n\n日本語の文章 and emoji \u{1F600}.");
    expect(html).toContain('id="dónde-despierta"');
    expect(html).toContain("日本語の文章");
    expect(html).toContain("\u{1F600}");
  });

  test("makes code blocks focusable so they scroll by keyboard", async () => {
    expect((await renderEssay("```rs\nlet x = 1;\n```")).html).toContain('tabindex="0"');
  });

  test("escapes angle brackets in text", async () => {
    expect((await renderEssay("a &lt;script&gt; b")).html).toBe("<p>a &#x3C;script> b</p>");
  });

  test("renders tables with alignment and no style attribute", async () => {
    const { html } = await renderEssay("| a | b |\n|:-|-:|\n| 1 | 2 |");
    expect(html).toContain("<table>");
    expect(html).not.toContain("style=");
  });

  test("rejects oversized input", async () => {
    await expect(renderEssay("a".repeat(MAX_SOURCE_CHARS + 1))).rejects.toThrow("exceeds");
  });
});

describe("slugify", () => {
  test("joins words and falls back for empty text", async () => {
    expect(slugify("  Hello, World!  ")).toBe("hello-world");
    expect(slugify("!!!")).toBe("section");
  });
});

describe("syntax highlighting", () => {
  test("wraps tokens in classes and never emits a style attribute", async () => {
    const { html } = await renderEssay("```rust\nlet x: u32 = 1; // note\n```");
    expect(html).toContain('class="shiki"');
    expect(html).toContain('class="language-rust"');
    expect(html).toMatch(/<span class="tok-keyword">let<\/span>/);
    expect(html).toContain("tok-comment");
    expect(html).not.toContain("style=");
    expect(html).not.toContain("var(--");
  });

  test("keeps the code text intact, escaped, and one line span per line", async () => {
    const { html } = await renderEssay("```ts\nconst a = '<b>';\nconst c = 2;\n```");
    expect(html.match(/class="line"/g)).toHaveLength(2);
    expect(html).toContain("&#x3C;b>");
    expect(html).not.toContain("<b>");
  });

  test("leaves an unknown language and a fence with no language as plain text", async () => {
    const unknown = await renderEssay("```no-such-language\nplain <x>\n```");
    expect(unknown.html).not.toContain("tok-");
    expect(unknown.html).toContain("plain &#x3C;x>");
    const bare = await renderEssay("```\nplain\n```");
    expect(bare.html).not.toContain("tok-");
  });

  test("highlights several languages in one document", async () => {
    const { html } = await renderEssay('```json\n{"a": 1}\n```\n\n```python\ndef f(): pass\n```');
    expect(html.match(/<pre/g)).toHaveLength(2);
    expect(html).toContain("tok-");
    expect(html).not.toContain("style=");
  });

  test("highlighting keeps the script and event attribute defenses", async () => {
    const { html } = await renderEssay('```html\n<script>alert(1)</script><a onclick="x">\n```');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<a ");
    expect(html).toContain("&#x3C;");
  });
});

describe("headings", () => {
  test("extracts depth, id and text in document order", async () => {
    const { headings } = await renderEssay("# One\n\ntext\n\n## Two *em*\n\n### Three `code`");
    expect(headings).toEqual([
      { depth: 1, id: "one", text: "One" },
      { depth: 2, id: "two-em", text: "Two em" },
      { depth: 3, id: "three-code", text: "Three code" },
    ]);
  });

  test("a heading can never take a reserved page id", async () => {
    const ids = [...RESERVED_IDS];
    expect(ids).toEqual(expect.arrayContaining(["essay", "session", "sources", "main"]));
    const { html, headings } = await renderEssay(
      "## Essay\n\n## Session\n\n## Sources\n\n## Main\n\n## Session heading",
    );
    expect(headings.map((h) => h.id)).toEqual([
      "essay-2",
      "session-2",
      "sources-2",
      "main-2",
      "session-heading-2",
    ]);
    for (const reserved of RESERVED_IDS) expect(html).not.toContain(`id="${reserved}"`);
  });

  test("repeated reserved headings keep counting up", async () => {
    const { headings } = await renderEssay("## Session\n\n## Session\n\n## Session");
    expect(headings.map((h) => h.id)).toEqual(["session-2", "session-3", "session-4"]);
  });

  test("a natural heading that looks like a suffix never collides", async () => {
    const { headings } = await renderEssay("## Same\n\n## Same\n\n## Same 2\n\n## Same");
    const ids = headings.map((h) => h.id);
    expect(ids).toEqual(["same", "same-2", "same-2-2", "same-3"]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("thousands of repeated headings stay fast and unique", async () => {
    const count = 20_000;
    const started = performance.now();
    const { headings } = await renderEssay(
      Array.from({ length: count }, () => "## Same").join("\n\n"),
    );
    expect(new Set(headings.map((h) => h.id)).size).toBe(count);
    expect(headings[count - 1]?.id).toBe(`same-${count}`);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe("unsupported content", () => {
  test("interactive HTML, embeds and unknown directives never reach the page", async () => {
    const source = [
      '<iframe src="https://evil.test"></iframe>',
      "",
      '<button onclick="x()">go</button>',
      "",
      '<object data="x"></object> <embed src="x"> <form action="x"><input name="q"></form>',
      "",
      '<a href="https://ok.test" onmouseover="x()">link</a>',
      "",
      ':::widget{kind="script"}',
      "x",
      ":::",
    ].join("\n");
    const { html } = await renderEssay(source);
    for (const banned of [
      "<iframe",
      "<button",
      "<object",
      "<embed",
      "<form",
      "onmouseover",
      "onclick",
    ]) {
      expect(html).not.toContain(banned);
    }
    expect(html).not.toContain("<script");
  });

  test("a footnote of any kind stays its Markdown text as the fallback", async () => {
    const { html, footnotes } = await renderEssay(
      'Claim.[^restart]\n\n[^restart]: {kind: "source", sourceId: "x"} Inspect the pinned source.',
    );
    expect(footnotes[0]).toContain("Inspect the pinned source.");
    expect(html).toContain("data-footnote-ref");
    expect(html).toContain('href="#user-content-fn-restart"');
  });

  test("a footnote reference with no definition stays plain text", async () => {
    const { html } = await renderEssay("Claim.[^missing]");
    expect(html).toContain("[^missing]");
    expect(html).not.toContain("data-footnote-ref");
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

  test("footnotes keep their own order across renders", async () => {
    const first = await renderEssay(SOURCE);
    const second = await renderEssay(SOURCE);
    expect(second).toEqual(first);
    expect(first.footnotes).toEqual(["First.", "Second."]);
  });
});

function table(columns: number, rows: number): string {
  const header = `|${Array.from({ length: columns }, () => " h |").join("")}`;
  const rule = `|${Array.from({ length: columns }, () => " - |").join("")}`;
  const row = `|${Array.from({ length: columns }, () => " c |").join("")}`;
  return [header, rule, ...Array.from({ length: rows }, () => row)].join("\n");
}

async function fieldOfRender(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof RenderError) return error.field;
    throw error;
  }
  throw new Error("expected a RenderError");
}

describe("rendering bounds", () => {
  test("the bounds leave headroom over the largest fixture", async () => {
    const fixture = readFileSync(
      join(import.meta.dir, "../../../fixtures/essays/where-does-an-agent-wake-up.md"),
      "utf8",
    );
    const { html } = await renderEssay(fixture);
    expect(html.length * 100).toBeLessThan(MAX_RENDERED_CHARS);
  });

  test("a table at the cell bound renders and one cell more fails", async () => {
    const columns = 10;
    const rows = MAX_TABLE_CELLS / columns - 1;
    const { html } = await renderEssay(table(columns, rows));
    expect(html.match(/<td/g)?.length).toBe(columns * rows);
    expect(await fieldOfRender(() => renderEssay(table(columns, rows + 1)))).toBe("body");
  });

  test("a small table that pads to a huge grid fails before it is built", async () => {
    const wide = table(100, 100);
    expect(wide.length).toBeLessThan(MAX_SOURCE_CHARS);
    expect(await fieldOfRender(() => renderEssay(wide))).toBe("body");
    const ragged = `${table(100, 0)}\n${Array.from({ length: 200 }, () => "| x |").join("\n")}`;
    expect(await fieldOfRender(() => renderEssay(ragged))).toBe("body");
  });

  test("cells add up across tables", async () => {
    const half = table(10, MAX_TABLE_CELLS / 10 / 2);
    expect(await fieldOfRender(() => renderEssay(`${half}\n\ntext\n\n${half}`))).toBe("body");
  });

  test("output above the size bound fails the essay", async () => {
    const source = "word *em* ".repeat(1000);
    const { html } = await renderEssay(source);
    expect(
      await fieldOfRender(() => renderEssay(source, { maxRenderedChars: html.length - 1 })),
    ).toBe("body");
    expect((await renderEssay(source, { maxRenderedChars: html.length })).html).toBe(html);
  });

  test("the default output bound sits above the highlighted worst case", async () => {
    const code = `\`\`\`js\n${"const a = b.c(d) + 1;\n".repeat(8000)}\`\`\``;
    const { html } = await renderEssay(code);
    expect(html.length).toBeLessThan(MAX_RENDERED_CHARS);
  });
});
