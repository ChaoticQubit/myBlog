import { describe, expect, test } from "bun:test";
import { canonical, fromEditor, MAX_EDITOR_DEPTH, MAX_EDITOR_VALUES, toEditor } from "./editor";
import type { Doc, Inline } from "./model";
import {
  MAX_BLOCKS,
  MAX_DEPTH,
  MAX_ITEMS,
  MAX_PROBLEMS,
  MAX_TABLE_CELLS,
  MAX_TEXT_CHARS,
  parseDoc,
} from "./parse";

type Node = Record<string, unknown>;

const text = (value: string, ...marks: unknown[]): Node =>
  marks.length === 0 ? { type: "text", text: value } : { type: "text", text: value, marks };
const paragraph = (content: Node[] = [], id: unknown = "p"): Node => ({
  type: "paragraph",
  attrs: { id },
  content,
});
const item = (content: Node[] = []): Node => ({
  type: "listItem",
  content: [{ type: "paragraph", content }],
});
const list = (items: Node[]): Node => ({
  type: "bulletList",
  attrs: { id: "l" },
  content: items,
});
const note = (noteId: unknown, content: Node[] | null): Node => ({
  type: "note",
  attrs: { noteId, content },
});
const cell = (type: string, attrs: Node = {}): Node => ({
  type,
  attrs: { colspan: 1, rowspan: 1, colwidth: null, align: null, ...attrs },
  content: [{ type: "paragraph" }],
});
const table = (...rows: Node[][]): Node => ({
  type: "table",
  attrs: { id: "t" },
  content: rows.map((cells) => ({ type: "tableRow", content: cells })),
});
const link = (href: string) => ({ type: "link", attrs: { href } });
const json = (...content: unknown[]) => ({ type: "doc", content });

function read(value: unknown) {
  const result = fromEditor(value);
  if (!result.ok) throw new Error(JSON.stringify(result.problems.slice(0, 3)));
  return result;
}

function problems(value: unknown): string[] {
  const result = fromEditor(value);
  if (result.ok) throw new Error("expected a refusal");
  return result.problems.map((problem) => `${problem.path}: ${problem.reason}`);
}

function doc(blocks: unknown[]): Doc {
  const result = parseDoc({ version: 1, blocks });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.doc;
}

describe("canonical form", () => {
  const content: Inline[] = [
    { type: "text", text: "a", marks: ["code", "bold"] },
    { type: "text", text: "b", marks: ["bold", "code"] },
    { type: "text", text: "c", marks: [] },
    { type: "link", href: "/x", content: [{ type: "text", text: "d" }] },
    { type: "link", href: "/empty", content: [] },
    { type: "link", href: "/x", content: [{ type: "text", text: "e" }] },
  ];

  test("joins equal runs and neighbouring links, orders marks, drops empty links", () => {
    const input = doc([{ id: "p", type: "paragraph", content }]);
    const [block] = canonical(input, new Map()).doc.blocks;
    expect(block).toStrictEqual({
      id: input.blocks[0]?.id,
      type: "paragraph",
      content: [
        { type: "text", text: "ab", marks: ["bold", "code"] },
        { type: "text", text: "c" },
        { type: "link", href: "/x", content: [{ type: "text", text: "de" }] },
      ],
    } as never);
  });

  test("keeps the notes the text cites, directly or through a note", () => {
    const input = doc([{ id: "p", type: "paragraph", content: [{ type: "note", noteId: "a" }] }]);
    const notes = new Map<string, Inline[]>([
      ["a", [{ type: "note", noteId: "b" }]],
      ["b", [{ type: "text", text: "deep" }]],
      ["unused", [{ type: "text", text: "gone" }]],
    ]);
    expect([...canonical(input, notes).notes.keys()]).toEqual(["a", "b"]);
    const back = read(toEditor(input, notes));
    expect(back.notes).toStrictEqual(canonical(input, notes).notes);
  });
});

describe("ids", () => {
  test("mints one for a new block and for a repeated id, keeps the rest", () => {
    const { doc: out } = read(
      json(paragraph([], "a"), paragraph([], "a"), paragraph([], null), paragraph([], "b")),
    );
    const ids = out.blocks.map((block) => block.id);
    expect(ids[0]).toBe("a" as never);
    expect(ids[3]).toBe("b" as never);
    expect(new Set(ids).size).toBe(4);
  });

  test("gives a new note an id", () => {
    const { doc: out, notes } = read(json(paragraph([note(null, [text("x")])])));
    const [block] = out.blocks;
    const [ref] = block?.type === "paragraph" ? block.content : [];
    expect(ref?.type).toBe("note");
    expect([...notes.keys()]).toEqual([ref?.type === "note" ? ref.noteId : ""]);
  });

  test("two new notes with the same text stay two notes", () => {
    const { notes } = read(json(paragraph([note(null, [text("x")]), note(null, [text("x")])])));
    expect(notes.size).toBe(2);
  });

  test("a note cited twice stays one, copies that differ become two", () => {
    const same = read(json(paragraph([note("n", [text("x")]), note("n", [text("x")])])));
    expect([...same.notes.keys()]).toEqual(["n"]);
    const split = read(
      json(paragraph([note("n", [text("x")]), note("n", [text("y")]), note("n", [text("y")])])),
    );
    expect(split.notes.size).toBe(2);
    expect(split.notes.get("n")).toStrictEqual([{ type: "text", text: "x" }]);
  });

  test("a reference without text keeps its id and writes no note", () => {
    const { notes } = read(json(paragraph([note("source-1", null)])));
    expect(notes.size).toBe(0);
  });
});

describe("refusals", () => {
  const inline = (node: unknown) => json(paragraph([node as Node]));
  const cases: [string, unknown, string][] = [
    ["not an object", 7, ": must be an object"],
    ["not a doc", { type: "paragraph" }, "type: must be doc"],
    ["unknown key", { type: "doc", extra: 1 }, "extra: is an unknown key"],
    ["unknown block", json({ type: "iframe" }), "content[0].type: is not a known block"],
    ["inline as block", json(text("x")), "content[0].type: is not a known block"],
    ["block as inline", inline(paragraph()), "content[0].content[0].type: is not a known inline"],
    [
      "unknown attribute",
      json({ type: "paragraph", attrs: { style: "x" } }),
      "content[0].attrs.style: is an unknown key",
    ],
    [
      "unknown mark",
      inline(text("x", { type: "underline" })),
      "marks[0].type: is not a known mark",
    ],
    [
      "mark attribute",
      inline(text("x", { type: "bold", attrs: { a: 1 } })),
      "attrs.a: is an unknown",
    ],
    ["repeated mark", inline(text("x", { type: "bold" }, { type: "bold" })), "repeats a mark"],
    ["two links", inline(text("x", link("/a"), link("/b"))), "repeats a mark"],
    ["empty text", inline(text("")), "content[0].content[0].text: must be a non-empty string"],
    ["number text", inline({ type: "text", text: 1 }), "text: must be a non-empty string"],
    ["marked break", inline({ type: "hardBreak", marks: [{ type: "bold" }] }), "only a link"],
    ["unsafe link", inline(text("x", link("javascript:alert(1)"))), "blocks[0].content[0].href"],
    ["new note without text", inline(note(null, null)), "a new note needs its text"],
    ["bad note id", inline(note(5, [text("x")])), "attrs.noteId: must be an id or null"],
    [
      "bad note text",
      inline(note("n", [{ type: "image" }])),
      "content[0].attrs.content[0].type: is not a known inline",
    ],
    [
      "unsafe link in a note",
      inline(note("n", [text("x", link("javascript:1"))])),
      "notes.n.content[0].href",
    ],
    [
      "content in a divider",
      json({ type: "horizontalRule", content: [text("x")] }),
      "content[0].content: must be empty",
    ],
    [
      "marks on a block",
      json({ type: "paragraph", marks: [{ type: "bold" }] }),
      "content[0].marks: is an unknown key",
    ],
    [
      "marked code",
      json({ type: "codeBlock", content: [text("x", { type: "bold" })] }),
      "content[0].content[0].marks: is an unknown key",
    ],
    ["heading level 1", json({ type: "heading", attrs: { level: 1 } }), "blocks[0].level"],
    [
      "item without a paragraph",
      json(list([{ type: "listItem", content: [] }])),
      "content[0].content[0].content[0]: must be a paragraph",
    ],
    [
      "task with a second block",
      json({
        type: "taskList",
        content: [
          {
            type: "taskItem",
            attrs: { checked: false },
            content: [{ type: "paragraph" }, { type: "paragraph" }],
          },
        ],
      }),
      "content[0].content[0].content: must be one paragraph",
    ],
    ["merged cell", json(table([cell("tableHeader", { colspan: 2 })])), "attrs.colspan: must be 1"],
    [
      "column width",
      json(table([cell("tableHeader", { colwidth: [9] })])),
      "colwidth: must be null",
    ],
    [
      "header cell below the header",
      json(table([cell("tableHeader")], [cell("tableHeader")])),
      "content[0].content[1].content[0].type: must be tableCell",
    ],
    ["no header row", json(table([cell("tableCell")])), "type: must be tableHeader"],
    [
      "cell aligned against its column",
      json(table([cell("tableHeader")], [cell("tableCell", { align: "left" })])),
      "attrs.align: must match the header",
    ],
  ];

  test.each(cases)("%s", (_, value, expected) => {
    expect(problems(value).join("\n")).toContain(expected);
  });
});

describe("limits", () => {
  const nested = (levels: number): Node => {
    let block = paragraph([], null);
    for (let i = 1; i < levels; i++) block = { type: "blockquote", content: [block] };
    return block;
  };
  const many = <T>(count: number, make: () => T): T[] => Array.from({ length: count }, make);
  const passing: [string, unknown, unknown, string][] = [
    ["depth", json(nested(MAX_DEPTH)), json(nested(MAX_DEPTH + 1)), "nests deeper than"],
    [
      "blocks",
      json(...many(MAX_BLOCKS, () => paragraph([], null))),
      json(...many(MAX_BLOCKS + 1, () => paragraph([], null))),
      "blocks in total",
    ],
    [
      "items",
      json(list(many(MAX_ITEMS, item))),
      json(list(many(MAX_ITEMS + 1, item))),
      "items in total",
    ],
    [
      "cells",
      json(table(many(MAX_TABLE_CELLS, () => cell("tableHeader")))),
      json(table(many(MAX_TABLE_CELLS + 1, () => cell("tableHeader")))),
      "table cells in total",
    ],
    [
      "text",
      json(paragraph([text("a".repeat(MAX_TEXT_CHARS))])),
      json(paragraph([text("a".repeat(MAX_TEXT_CHARS + 1))])),
      "characters of text in total",
    ],
    [
      "note text",
      json(paragraph([note("n", [text("a".repeat(MAX_TEXT_CHARS))])])),
      json(paragraph([note("n", [text("a".repeat(MAX_TEXT_CHARS + 1))])])),
      "characters of text in total",
    ],
    [
      "note count",
      json(paragraph(many(MAX_BLOCKS, () => note(null, [])))),
      json(paragraph(many(MAX_BLOCKS + 1, () => note(null, [])))),
      "notes: passes",
    ],
  ];

  test.each(passing)("%s", (_, inside, outside, reason) => {
    expect(fromEditor(inside).ok).toBe(true);
    expect(problems(outside).join("\n")).toContain(reason);
  });

  test("problems stop at the limit", () => {
    expect(problems(json(...many(500, () => ({ type: "x" }))))).toHaveLength(MAX_PROBLEMS);
  });

  test("deep JSON is refused by name before it is read", () => {
    let value: unknown = [];
    for (let i = 0; i < 100_000; i++) value = [value];
    const [first] = problems({ type: "doc", content: value });
    expect(first).toContain(`nests deeper than ${MAX_EDITOR_DEPTH}`);
    expect(first?.startsWith("content[0][0]")).toBe(true);
  });

  test("a huge list is refused without reading any of it", () => {
    let reads = 0;
    const content = new Proxy(new Array(MAX_EDITOR_VALUES + 1), {
      get(target, key, receiver) {
        if (key !== "length") reads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    expect(problems({ type: "doc", content }).join()).toContain("values");
    expect(reads).toBe(0);
  });

  test("a huge object is refused", () => {
    const attrs: Record<string, number> = {};
    for (let i = 0; i <= MAX_EDITOR_VALUES; i++) attrs[i] = 0;
    expect(problems(json({ type: "paragraph", attrs })).join()).toContain("values");
  });
});
