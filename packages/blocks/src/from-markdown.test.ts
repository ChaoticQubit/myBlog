import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderEssay } from "@myblog/content/render";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { fromMarkdown, MarkdownError, sealed, withoutTextRewrites } from "./from-markdown";
import { parseDoc } from "./parse";
import { plainText } from "./text";

const fixtures = join(import.meta.dir, "../../../fixtures");
const files = ["essays", "unfinished"].flatMap((folder) =>
  readdirSync(join(fixtures, folder))
    .filter((name) => name.endsWith(".md"))
    .map((name) => join(folder, name)),
);
const body = (file: string) =>
  readFileSync(join(fixtures, file), "utf8").replace(/^---\n[\s\S]*?\n---\n/, "");

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"' };
const squeeze = (text: string) => text.replace(/\s+/g, " ").trim();

function shown(html: string): string {
  return squeeze(
    html
      .replace(/<section data-footnotes[\s\S]*?<\/section>/g, "")
      .replace(/<sup><a [^>]*data-footnote-ref[^>]*>\d+<\/a><\/sup>/g, "")
      .replace(/<[^>]*>/g, "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
      .replace(/&(amp|lt|gt|quot);/g, (_, name: string) => ENTITIES[name] ?? ""),
  );
}

const messages = (source: string) =>
  fromMarkdown(source).warnings.map((w) => `${w.line}: ${w.message}`);
const blocks = (source: string) => fromMarkdown(source).doc.blocks as readonly unknown[];
const t = (text: string, ...marks: string[]) =>
  marks.length === 0 ? { type: "text", text } : { type: "text", text, marks };
const p = (id: string, ...content: unknown[]) => ({ id, type: "paragraph", content });
const item = (text: string, ...children: unknown[]) => ({ content: [t(text)], children });

describe("fixtures", () => {
  test("finds them", () => expect(files.length).toBeGreaterThan(5));

  for (const file of files) {
    test(`${file} imports without a warning and reads as the site shows it`, async () => {
      const source = body(file);
      const result = fromMarkdown(source);
      expect(result.warnings).toEqual([]);
      expect(parseDoc(result.doc).ok).toBe(true);
      expect(squeeze(plainText(result.doc))).toBe(shown((await renderEssay(source)).html));
    });
  }
});

describe("conversion", () => {
  test("gives the same document for the same text", () => {
    const source = "## A\n\n- b\n  > c\n\n| d |\n| - |\n";
    expect(fromMarkdown(source)).toEqual(fromMarkdown(source));
    expect(blocks(source).map((b) => (b as { id: string }).id)).toEqual(["b1", "b4", "b5"]);
  });

  test("asserts that it was given text", () => {
    expect(() => fromMarkdown(1 as unknown as string)).toThrow("source must be a string");
  });

  test("ties a footnote reference to the content of its definition", () => {
    const result = fromMarkdown("a[^Re-st]\n\n[^re-st]: see *this*\n");
    expect(result.doc.blocks).toMatchObject([p("b1", t("a"), { type: "note", noteId: "re-st" })]);
    expect([...result.notes]).toEqual([["re-st", [t("see "), t("this", "italic")]]] as never);
    expect(result.warnings).toEqual([]);
  });

  test("reads marks, links, breaks and reference links", () => {
    const source = "**a _b_** ~~c~~ `d` [e](#f)\\\n[g][h] www.i.com\n\n[h]: /j\n";
    expect(blocks(source)).toEqual([
      p(
        "b1",
        t("a ", "bold"),
        t("b", "bold", "italic"),
        t(" "),
        t("c", "strike"),
        t(" "),
        t("d", "code"),
        t(" "),
        { type: "link", href: "#f", content: [t("e")] },
        { type: "break" },
        { type: "link", href: "/j", content: [t("g")] },
        t(" "),
        { type: "link", href: "http://www.i.com", content: [t("www.i.com")] },
      ),
    ]);
    expect(messages(source)).toEqual([]);
  });

  test("keeps every item of a list that mixes tasks and plain items", () => {
    const source = "- a\n- [x] b\n- c\n";
    expect(blocks(source)).toMatchObject([
      { type: "list", style: "bullet", items: [item("a")] },
      { type: "tasks", items: [{ checked: true, content: [t("b")] }] },
      { type: "list", style: "bullet", items: [item("c")] },
    ]);
    expect(messages(source)).toEqual([
      "1: list mixing tasks and plain items was split into separate lists",
    ]);
  });

  test("keeps what a task item holds below its first line", () => {
    const source = "- [ ] a\n\n  b\n- [ ] c\n";
    expect(blocks(source)).toMatchObject([
      { type: "tasks", items: [{ content: [t("a")] }] },
      { type: "paragraph", content: [t("b")] },
      { type: "tasks", items: [{ content: [t("c")] }] },
    ]);
    expect(messages(source)).toEqual(["1: blocks inside a task item were moved after the list"]);
  });
});

describe("warnings", () => {
  const cases: [string, string, string[], string][] = [
    ["raw block HTML", "a\n\n<div>x</div>\n", ["3: raw HTML dropped: <div>x</div>"], "a"],
    [
      "raw inline HTML",
      "a <b>x</b>",
      ["1: raw HTML dropped: <b>", "1: raw HTML dropped: </b>"],
      "a x",
    ],
    ["a level 1 heading", "# T", ["1: level 1 heading became level 2"], "T"],
    [
      "an image",
      "a ![cat](https://e.com/c.png) b",
      ['1: image dropped: alt "cat", address "https://e.com/c.png"'],
      "a  b",
    ],
    ["a rejected link", "[a](../b.md)", ['1: link dropped, its text kept: "../b.md"'], "a"],
    ["a link title", '[a](/b "c")', ['1: link title dropped: "c"'], "a"],
    [
      "an undefined footnote",
      "a[^z]",
      ["1: footnote [^z] has no definition, kept as text"],
      "a[^z]",
    ],
    ["an unused definition", "a\n\n[b]: /c\n", ['3: link definition "b" is never used'], "a"],
    ["a code fence setting", "```ts {1,2}\nx\n```", ['1: code fence info dropped: "{1,2}"'], "x"],
    ["a code language", "```a.b\nx\n```", ['1: code language dropped: "a.b"'], "x"],
    ["a numbered start", "3. a", ["1: numbered list now starts at 1, not 3"], "a"],
    [
      "a ragged table row",
      "| a |\n| - |\n| b | c |",
      ['3: table cell dropped, the row is wider than its header: "c"'],
      "a\nb",
    ],
    ["a reference link title", '[a][b]\n\n[b]: /c "d"', ['1: link title dropped: "d"'], "a"],
    [
      "formatting in an embed title",
      "[**a**](youtube:x)",
      ["1: formatting in an embed title dropped"],
      "a",
    ],
    ["an embed link title", '[a](vimeo:1 "b")', ['1: link title dropped: "b"'], "a"],
    [
      "an unusable footnote id",
      "x[^É]\n\n[^É]: y",
      [
        '1: footnote id "é" is not usable, kept as text',
        '3: footnote "é" dropped, its id is not usable',
      ],
      "x[^É]",
    ],
    [
      "an undefined footnote in link text",
      "[a[^z]](/b)",
      ["1: footnote [^z] has no definition, kept as text"],
      "a[^z]",
    ],
    ["a bare address left as text", "(a)http://b.com", [], "(a)http://b.com"],
  ];

  for (const [name, source, expected, text] of cases.slice(0, -1)) {
    test(`names ${name}`, () => {
      expect(messages(source)).toEqual(expected);
      expect(plainText(fromMarkdown(source).doc)).toBe(text);
    });
  }

  test("names a footnote definition that nothing cites and keeps it", () => {
    const result = fromMarkdown("a\n\n[^b]: c\n");
    expect(result.notes.get("b")).toEqual([t("c")] as never);
    expect(messages("a\n\n[^b]: c\n")).toEqual(['3: footnote "b" is never referenced']);
  });

  test("flattens a definition with blocks into inline content", () => {
    const source = "a[^b]\n\n[^b]: c\n\n    - d\n\n    ```\n    e\n    ```\n";
    const result = fromMarkdown(source);
    expect(result.notes.get("b")).toEqual([
      t("c"),
      { type: "break" },
      t("d"),
      { type: "break" },
      t("e", "code"),
    ] as never);
    expect(messages(source)).toEqual(['3: footnote "b" holds more than inline content, flattened']);
  });

  test("does not copy a definition nested in a definition", () => {
    const result = fromMarkdown("a[^b][^c]\n\n[^b]: d\n\n    [^c]: e\n");
    expect(result.notes.get("b")).toEqual([t("d")] as never);
    expect(result.notes.get("c")).toEqual([t("e")] as never);
  });

  test("takes a long tight list with a mark in every item", () => {
    expect(fromMarkdown("- **a**\n".repeat(1500)).warnings).toEqual([]);
    expect(() => fromMarkdown(`x\n${"    - **a\n".repeat(2001)}`)).toThrow(MarkdownError);
  });

  test("flattens nesting past the limit without losing text", () => {
    for (const source of [
      `${">".repeat(12)} deep`,
      Array.from({ length: 12 }, (_, i) => `${"  ".repeat(i)}- item${i}`).join("\n"),
    ]) {
      const result = fromMarkdown(source);
      expect(parseDoc(result.doc).ok).toBe(true);
      expect(result.warnings.map((w) => w.message).join()).toContain("nesting");
      for (const word of source.match(/deep|item\d+/g) ?? []) {
        expect(plainText(result.doc)).toContain(word);
      }
    }
  });
});

describe("the parser without text rewrites", () => {
  test("links the same bare addresses as the site renderer on ordinary prose", async () => {
    const source = "a www.x.com (see:http://y.com) <http://z.com> me@x.com, http://q.com/a_b.";
    const html = (await renderEssay(source)).html;
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    const [first] = blocks(source) as { content: { type: string; href?: string }[] }[];
    expect(first?.content.flatMap((i) => (i.href === undefined ? [] : [i.href]))).toEqual(
      hrefs as string[],
    );
  });

  test("keeps an escaped address as text", () => {
    const source = "www\\.a.com http\\://a.com a\\@b.com";
    expect(blocks(source)).toEqual([p("b1", t("www.a.com http://a.com a@b.com"))]);
    expect(messages(source)).toEqual([]);
  });

  test("refuses to run if the plugin it edits is absent", () => {
    expect(() => unified().use(remarkParse).use(withoutTextRewrites).freeze()).toThrow(
      "text rewrite",
    );
  });
});

describe("hostile input", () => {
  const bounded = (source: string) => {
    const started = performance.now();
    try {
      expect(parseDoc(fromMarkdown(source).doc).ok).toBe(true);
    } catch (error) {
      expect(error).toBeInstanceOf(MarkdownError);
    }
    expect(performance.now() - started).toBeLessThan(20_000);
  };
  const n = 200_000;
  const shapes: Record<string, string> = {
    "deep quotes": ">".repeat(n),
    "deep lists": "- ".repeat(n / 2),
    "nested emphasis on one line": `${"*a ".repeat(n / 6)}${" a*".repeat(n / 6)}`,
    "nested emphasis across lines": `${"*a\n".repeat(n / 6)}${"a*\n".repeat(n / 6)}`,
    "nested strikes": `${"~~a\n".repeat(n / 8)}${"a~~\n".repeat(n / 8)}`,
    "nested images": `${"![\n".repeat(n / 8)}${"](a)\n".repeat(n / 8)}`,
    "nested links in chunks": `${"[".repeat(30)}${"](a)".repeat(30)}\n\n`.repeat(1000),
    "emphasis in many chunks": `${"*a ".repeat(1000)}${" a*".repeat(1000)}\n\n`.repeat(33),
    "runs behind a table pipe": "|**a\n".repeat(n / 5),
    "long text": "a".repeat(n + 1),
    "many words": "a ".repeat(n / 2),
    "too much source": "a".repeat(2_000_000),
    "unclosed fences": "```\n".repeat(n / 4),
    "unclosed fence": `\`\`\`\n${"x\n".repeat(n / 2)}`,
    "unclosed brackets": "[a](".repeat(n / 4),
    "many table rows": `|a|\n|-|\n${"x\n".repeat(n / 2)}`,
    "wide ragged table": `${"|a".repeat(2000)}|\n${"|-".repeat(2000)}|\n${"x\n".repeat(2000)}`,
    "footnote definitions": "[^a]".repeat(n / 4),
    "deeply indented list": Array.from({ length: 600 }, (_, i) => `${"  ".repeat(i)}- a`).join(
      "\n",
    ),
    "null and lone surrogate": "a\u0000b\ud800c",
  };

  for (const [name, source] of Object.entries(shapes)) {
    test(`${name} ends in a result or a named error`, () => bounded(source), 60_000);
  }

  test("a table over the cell limit is a named error", () => {
    const source = `|a|b|\n|-|-|\n${"|c|d|\n".repeat(2600)}`;
    expect(() => fromMarkdown(source)).toThrow(MarkdownError);
    expect(() => fromMarkdown(source)).toThrow("table cells");
  });

  test("the seal refuses a document that conversion should never build", () => {
    const bad = { version: 1, blocks: [{ id: "a", type: "nope" }] };
    expect(() => sealed(bad)).toThrow("conversion built a bad document");
  });
});
