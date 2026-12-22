import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { validDoc } from "./doc.arbitrary";
import { fromMarkdown, type Notes } from "./from-markdown";
import type { Doc, Inline, Mark } from "./model";
import { parseDoc } from "./parse";
import { toMarkdown } from "./to-markdown";

const ORDER: Mark[] = ["bold", "italic", "strike", "code"];
type Loose = Record<string, unknown>;

function inlines(content: readonly Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const inline of content) {
    if (inline.type === "note") out.push({ type: "note", noteId: inline.noteId.toLowerCase() });
    else if (inline.type === "link") {
      out.push({ ...inline, content: inlines(inline.content) });
    } else if (inline.type === "break") out.push(inline);
    else {
      const marks = ORDER.filter((mark) => inline.marks?.includes(mark));
      const text = marks.includes("code") ? inline.text.replace(/\r\n|\r|\n/g, " ") : inline.text;
      const last = out.at(-1);
      const next =
        marks.length === 0
          ? { type: "text" as const, text }
          : { type: "text" as const, text, marks };
      if (last?.type === "text" && String(last.marks ?? []) === String(marks)) {
        out[out.length - 1] = { ...next, text: last.text + text };
      } else out.push(next);
    }
  }
  return out;
}

/** The document as Markdown can carry it: no ids, one spelling of each inline run. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    const first = (value[0] ?? {}) as Loose;
    const run = ["text", "link", "note", "break"].includes(String(first.type));
    return (run ? inlines(value as Inline[]) : value).map(canonical);
  }
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "id")
      .map(([key, child]) => [key, canonical(child)]),
  );
}

function roundTrip(doc: Doc, notes: Notes = new Map()) {
  const markdown = toMarkdown(doc, notes);
  return { markdown, ...fromMarkdown(markdown) };
}

function parsed(blocks: unknown[]): Doc {
  const result = parseDoc({ version: 1, blocks });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.doc;
}

const t = (text: string, ...marks: Mark[]) =>
  marks.length === 0 ? { type: "text" as const, text } : { type: "text" as const, text, marks };
const br = { type: "break" as const };
const para = (...content: unknown[]) => ({ id: "x", type: "paragraph", content });
function numbered(blocks: unknown[]): unknown[] {
  let next = 0;
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (typeof value !== "object" || value === null) return value;
    const entries = Object.entries(value).map(([key, child]) => [key, visit(child)]);
    const node = Object.fromEntries(entries) as Loose;
    const isBlock = !["text", "link", "note", "break", undefined].includes(node.type as string);
    return isBlock ? { ...node, id: `k${next++}` } : node;
  };
  return blocks.map(visit);
}

function same(blocks: unknown[], notes: Notes = new Map()) {
  const doc = parsed(numbered(blocks));
  const back = roundTrip(doc, notes);
  expect({ md: back.markdown, doc: canonical(back.doc) }).toEqual({
    md: back.markdown,
    doc: canonical(doc),
  });
  return back;
}

const NASTY = [
  "*a*",
  "_a_",
  "**",
  "~~x~~",
  "~x~",
  "`x`",
  "```",
  "# h",
  "#",
  "a #",
  "> q",
  "- x",
  "+ x",
  "* x",
  "1. x",
  "12) x",
  "---",
  "***",
  "===",
  ":-",
  "| a |",
  "a|b",
  "[a](b)",
  "![a](b)",
  "[^a]",
  "[^a]: b",
  "[a]: /b",
  "[ ] x",
  "[x] y",
  "[!NOTE]",
  "<b>x</b>",
  "<x-br/>",
  "<!-- c -->",
  "&amp;",
  "&#32;",
  "\\",
  "a\\",
  "www.a.com",
  "http://a.com",
  "HTTPS://A.COM",
  "a@b.com",
  "<http://a.com>",
  "    code",
  "  a  ",
  " ",
  "\t",
  "\n",
  "a\n\nb",
  "a\n# b",
  "\r\n",
  "a  \nb",
  "!",
  "(x)",
  ": y",
  "^1",
  "{a}",
  "\u00a0",
  "\ufeff",
  "\v",
  "\f",
  "\u2028",
  ".",
  "a.",
  ".a",
  "word",
  "日本語",
  "😀",
];
const nasty = fc
  .array(fc.oneof(fc.constantFrom(...NASTY), fc.string({ unit: "grapheme", maxLength: 3 })), {
    minLength: 1,
    maxLength: 3,
  })
  .map((parts) => parts.join(""))
  .filter((s) => s !== "" && s.isWellFormed() && !s.includes("\u0000"));
const marked = fc.record({
  type: fc.constant("text" as const),
  text: nasty,
  marks: fc.uniqueArray(fc.constantFrom(...ORDER)),
});
const leaf = fc.oneof(
  { weight: 6, arbitrary: marked },
  { weight: 1, arbitrary: fc.constant({ type: "note" as const, noteId: "a" }) },
  { weight: 1, arbitrary: fc.constant(br) },
);
const run = fc.array(
  fc.oneof(
    { weight: 4, arbitrary: leaf },
    {
      weight: 1,
      arbitrary: fc.record({
        type: fc.constant("link" as const),
        href: fc.constantFrom("/a", "#b", "http://c.com/d(e) f<g>&h|i", "mailto:j@k.com"),
        content: fc.array(leaf, { maxLength: 3 }),
      }),
    },
  ),
  { maxLength: 6 },
);
/** The one known gap: a table cannot hold a backslash before a pipe inside code. */
function pipeInCode(value: unknown, inTable = false): boolean {
  if (typeof value !== "object" || value === null) return false;
  const node = value as Loose;
  if (inTable && (node.marks as Mark[] | undefined)?.includes("code")) {
    return String(node.text).includes("\\|");
  }
  const within = inTable || node.type === "table";
  return Object.values(node).some((child) => pipeInCode(child, within));
}

const nastyBlocks = fc.tuple(run, run, nasty, nasty).map(([a, b, s, u]) => [
  para(...a),
  { type: "heading", level: 3, content: b },
  {
    type: "list",
    style: "bullet",
    items: [
      { content: a, children: [para(...b)] },
      { content: b, children: [] },
    ],
  },
  { type: "list", style: "number", items: [{ content: [], children: [para(...a)] }] },
  {
    type: "tasks",
    items: [
      { checked: true, content: a },
      { checked: false, content: b },
    ],
  },
  { type: "quote", children: [para(...b)], cite: s },
  { type: "callout", tone: "tip", children: [para(...a)] },
  { type: "table", align: ["left", null], header: [a, b], rows: [[b, a]] },
  { type: "code", language: null, code: s, caption: u },
  { type: "image", assetId: "z", alt: s, caption: u, size: "wide" },
  { type: "embed", provider: "vimeo", videoId: "9", title: s },
]);

describe("round trip", () => {
  test("any valid document comes back equal apart from ids", () => {
    fc.assert(
      fc.property(validDoc, (raw) => {
        const doc = parsed(raw.blocks);
        fc.pre(!pipeInCode(canonical(doc)));
        expect(canonical(roundTrip(doc).doc)).toEqual(canonical(doc));
      }),
      { numRuns: 1500 },
    );
  }, 120_000);

  test("text that looks like Markdown stays text", () => {
    fc.assert(
      fc.property(nastyBlocks, (blocks) => {
        const doc = parsed(numbered(blocks));
        fc.pre(!pipeInCode(canonical(doc)));
        const back = roundTrip(doc, new Map([["a", [t("n")]]]));
        expect(canonical(back.doc)).toEqual(canonical(doc));
      }),
      { numRuns: 1500 },
    );
  }, 120_000);

  test("note content comes back, whatever it holds", () => {
    fc.assert(
      fc.property(run, (content) => {
        const doc = parsed([para({ type: "note", noteId: "n" })]);
        const notes = new Map<string, readonly Inline[]>([
          ["n", content],
          ["a", [t("x")]],
        ]);
        const back = roundTrip(doc, notes);
        expect(canonical(back.notes.get("n"))).toEqual(canonical(content));
      }),
      { numRuns: 500 },
    );
  }, 60_000);
});

describe("forms", () => {
  test("writes plain prose as plain Markdown", () => {
    const doc = parsed(
      numbered([
        { type: "heading", level: 2, content: [t("A title")] },
        para(t("Some "), t("bold", "bold"), t(" and "), t("slanted", "italic"), t(" words.")),
        { type: "list", style: "bullet", items: [{ content: [t("one")], children: [] }] },
        { type: "callout", tone: "warning", children: [para(t("Mind it."))] },
      ]),
    );
    expect(toMarkdown(doc, new Map())).toBe(
      "## A title\n\nSome **bold** and _slanted_ words.\n\n- one\n\n> [!WARNING]\n>\n> Mind it.\n",
    );
  });

  test("gives callout, embed, image size, captions and cite a form that reads back", () => {
    const back = same([
      { type: "callout", tone: "note", children: [] },
      { type: "embed", provider: "youtube", videoId: "abc_-1", title: "A [talk]" },
      { type: "image", assetId: "a1", alt: "cat", size: "text" },
      { type: "image", assetId: "a1", alt: "", caption: "", size: "wide" },
      { type: "code", language: "ts", code: "x\r", caption: 'say "a\\b" `c` &amp;\n' },
      { type: "code", language: null, code: "```\n\n", caption: "" },
      { type: "quote", children: [], cite: "" },
      { type: "quote", children: [para(t("q"))], cite: "Ursula" },
    ]);
    expect(back.warnings).toEqual([]);
  });

  test("keeps shapes plain Markdown cannot spell", () => {
    const back = same([
      para(),
      para(br),
      para(t("a"), br),
      para(br, br),
      para(t("a.", "bold"), t("b")),
      para(t("a"), t(" b ", "italic"), t("c")),
      { type: "heading", level: 6, content: [t("a"), br, t("#")] },
      { type: "list", style: "bullet", items: [] },
      { type: "list", style: "number", items: [] },
      { type: "tasks", items: [] },
      { type: "tasks", items: [{ checked: false, content: [] }] },
      { type: "list", style: "bullet", items: [{ content: [], children: [] }] },
      { type: "list", style: "bullet", items: [{ content: [t("second list")], children: [] }] },
      { type: "quote", children: [] },
      { type: "quote", children: [] },
      { type: "divider" },
    ]);
    expect(back.warnings).toEqual([]);
  });

  test("keeps a vertical tab, which has no character reference", () => {
    same([
      para(t("\va\v")),
      para(t("x"), t("\vb\v", "bold"), t("y")),
      para(t("\v", "italic")),
      { type: "heading", level: 2, content: [t("\v")] },
    ]);
    const notes = new Map([["n", [t("a\v")]]]);
    const back = roundTrip(parsed([para({ type: "note", noteId: "n" })]), notes);
    expect(back.notes.get("n")).toEqual([t("a\v")]);
  });

  test("does not let a leading link turn into a definition", () => {
    const link = { type: "link", href: "/a", content: [t("[a]: /b", "code")] };
    same([
      para(link),
      { type: "list", style: "bullet", items: [{ content: [link], children: [] }] },
      para({ type: "link", href: "/a", content: [t("x"), br, t("]:", "code")] }),
    ]);
    const back = roundTrip(
      parsed([para({ type: "note", noteId: "n" })]),
      new Map([["n", [link as Inline]]]),
    );
    expect(back.notes.get("n")).toEqual([link as Inline]);
  });

  test("lowercases a note id, as the site ties notes", () => {
    const back = roundTrip(
      parsed([para({ type: "note", noteId: "Ab" })]),
      new Map([["Ab", [t("n")]]]),
    );
    expect(back.doc.blocks).toMatchObject([{ content: [{ noteId: "ab" }] }]);
    expect(back.notes.get("ab")).toEqual([t("n")]);
    expect(back.warnings).toEqual([]);
  });

  test("turns a line break inside code into a space", () => {
    const back = roundTrip(parsed([para(t("a\nb", "code"))]));
    expect(back.doc.blocks).toMatchObject([{ content: [t("a b", "code")] }]);
  });

  test("cannot keep a backslash before a pipe in code inside a table", () => {
    const doc = parsed(
      numbered([{ type: "table", align: [null], header: [[t("a\\|b", "code")]], rows: [] }]),
    );
    expect(canonical(roundTrip(doc).doc)).not.toEqual(canonical(doc));
  });

  test("fails loudly on a block or inline it does not know", () => {
    const doc = (blocks: unknown[]) => ({ version: 1, blocks }) as unknown as Doc;
    expect(() => toMarkdown(doc([{ id: "a", type: "nope" }]), new Map())).toThrow("unknown block");
    expect(() => toMarkdown(doc([para({ type: "nope" })]), new Map())).toThrow("unknown inline");
  });
});
