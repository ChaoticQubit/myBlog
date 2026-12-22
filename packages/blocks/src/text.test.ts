import { describe, expect, test } from "bun:test";
import type { Doc } from "./model";
import { parseDoc } from "./parse";
import { plainText, wordCount } from "./text";

function docOf(...blocks: unknown[]): Doc {
  const result = parseDoc({ version: 1, blocks });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.doc;
}

const t = (text: string) => ({ type: "text", text });
const p = (id: string, ...content: unknown[]) => ({ id, type: "paragraph", content });

const every = docOf(
  { id: "1", type: "heading", level: 2, content: [t("Head")] },
  p(
    "2",
    t("one "),
    { type: "link", href: "/x", content: [t("two")] },
    { type: "note", noteId: "n" },
    { type: "break" },
    t("three"),
  ),
  {
    id: "3",
    type: "list",
    style: "number",
    items: [{ content: [t("item")], children: [p("4", t("nested"))] }],
  },
  { id: "5", type: "tasks", items: [{ checked: false, content: [t("task")] }] },
  { id: "6", type: "quote", children: [p("7", t("quoted"))], cite: "who" },
  { id: "8", type: "callout", tone: "note", children: [p("9", t("called"))] },
  { id: "10", type: "code", language: null, code: "let x", caption: "listing" },
  { id: "11", type: "image", assetId: "a", alt: "a cat", caption: "photo", size: "wide" },
  {
    id: "12",
    type: "table",
    align: [null, null],
    header: [[t("h1")], [t("h2")]],
    rows: [[[t("c1")], []]],
  },
  { id: "13", type: "embed", provider: "vimeo", videoId: "1", title: "talk" },
  { id: "14", type: "divider" },
);

describe("plainText", () => {
  test("gives every readable string in document order, one per line", () => {
    expect(plainText(every)).toBe(
      [
        "Head",
        "one two\nthree",
        "item",
        "nested",
        "task",
        "quoted",
        "who",
        "called",
        "let x",
        "listing",
        "a cat",
        "photo",
        "h1",
        "h2",
        "c1",
        "talk",
      ].join("\n"),
    );
  });

  test("asserts on a block type that cannot exist", () => {
    const forged = { version: 1, blocks: [{ id: "a", type: "html" }] } as unknown as Doc;
    expect(() => plainText(forged)).toThrow(/block type/);
  });

  test("asserts on an inline type that cannot exist", () => {
    const forged = { version: 1, blocks: [p("a", { type: "html" })] } as unknown as Doc;
    expect(() => plainText(forged)).toThrow(/inline type/);
  });
});

describe("wordCount", () => {
  test("counts space separated tokens that hold a letter or digit", () => {
    expect(wordCount(docOf())).toBe(0);
    expect(wordCount(docOf(p("a", t("it's 2 well-made - ... things"))))).toBe(4);
    expect(wordCount(docOf(p("a", t("Wo"), { ...t("rd"), marks: ["bold"] })))).toBe(1);
  });
});
