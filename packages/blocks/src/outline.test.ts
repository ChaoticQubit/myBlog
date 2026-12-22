import { describe, expect, test } from "bun:test";
import { RESERVED_IDS, renderEssay } from "@myblog/content/render";
import * as fc from "fast-check";
import type { Doc } from "./model";
import { outline } from "./outline";
import { parseDoc } from "./parse";

type Part = string | { note: string };

function docOf(...blocks: unknown[]): Doc {
  const result = parseDoc({ version: 1, blocks });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.doc;
}

const inline = (part: Part) =>
  typeof part === "string" ? { type: "text", text: part } : { type: "note", noteId: part.note };
const heading = (id: string, level: number, ...parts: Part[]) => ({
  id,
  type: "heading",
  level,
  content: parts.map(inline),
});
const anchorsOf = (doc: Doc) => [...outline(doc).anchors.values()];

async function oldAnchors(markdown: string): Promise<string[]> {
  return (await renderEssay(markdown)).headings.map((item) => item.id);
}

describe("outline", () => {
  test("nests headings by level, including skipped levels", () => {
    const result = outline(
      docOf(heading("a", 2, "A"), heading("b", 4, "B"), heading("c", 3, "C"), heading("d", 2, "D")),
    );
    const shape = (nodes: typeof result.tree): unknown =>
      nodes.map((node) => [node.anchor, shape(node.children)]);
    expect(shape(result.tree)).toEqual([
      [
        "a",
        [
          ["b", []],
          ["c", []],
        ],
      ],
      ["d", []],
    ]);
    expect(result.tree[0]).toMatchObject({ level: 2, text: "A" });
  });

  test("claims anchors in document order through quotes, callouts and lists", () => {
    const doc = docOf(
      { id: "q", type: "quote", children: [heading("a", 2, "Same")] },
      {
        id: "l",
        type: "list",
        style: "bullet",
        items: [{ content: [], children: [heading("b", 3, "Same")] }],
      },
      { id: "c", type: "callout", tone: "tip", children: [heading("d", 2, "Same")] },
    );
    expect(Object.fromEntries(outline(doc).anchors)).toEqual({
      a: "same",
      b: "same-2",
      d: "same-3",
    });
  });

  test("duplicates and reserved ids match the old renderer", async () => {
    const labels = ["a", "a", "a-2", "essay", "Sources", "top", "!!!", "section", "\uff21 B"];
    const doc = docOf(...labels.map((label, i) => heading(`h${i}`, 2, label)));
    expect(anchorsOf(doc)).toEqual(await oldAnchors(labels.map((l) => `## ${l}`).join("\n\n")));
    expect(anchorsOf(doc).slice(0, 5)).toEqual(["a", "a-2", "a-2-2", "essay-2", "sources-2"]);
  });

  test("code, links and hard breaks in a heading match the old renderer", async () => {
    const doc = docOf({
      id: "h",
      type: "heading",
      level: 2,
      content: [
        { type: "text", text: "run " },
        { type: "text", text: "bun", marks: ["code"] },
        { type: "break" },
        { type: "link", href: "/a", content: [{ type: "text", text: "now" }] },
      ],
    });
    expect(anchorsOf(doc)).toEqual(await oldAnchors("run `bun`\\\n[now](/a)\n---"));
  });

  test("notes number headings and reserve footnote ids as the old renderer does", async () => {
    const markdown = [
      "Intro[^early]",
      "## Title[^x] and[^early]",
      "## footnote label",
      "## user content fn x",
      "## user content fnref early 2",
      "[^early]: one",
      "[^x]: two",
    ].join("\n\n");
    const doc = docOf(
      { id: "p", type: "paragraph", content: [inline("Intro"), inline({ note: "early" })] },
      heading("a", 2, "Title", { note: "x" }, " and", { note: "early" }),
      heading("b", 2, "footnote label"),
      heading("c", 2, "user content fn x"),
      heading("d", 2, "user content fnref early 2"),
    );
    expect(anchorsOf(doc)).toEqual(await oldAnchors(markdown));
    expect(outline(doc).tree[0]?.text).toBe("Title and");
  });

  test("any run of plain headings matches the old renderer", async () => {
    const label = fc.oneof(
      fc.constantFrom(...RESERVED_IDS, "a", "a-2", "a-3", "A", "section", "???", "footnote-label"),
      fc.stringMatching(/^[a-z0-9]([a-z0-9 -]{0,10}[a-z0-9])?$/),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(label, { maxLength: 12 }), async (labels) => {
        const doc = docOf(...labels.map((text, i) => heading(`h${i}`, 2, text)));
        const markdown = labels.map((text) => `## ${text}`).join("\n\n");
        expect(anchorsOf(doc)).toEqual(await oldAnchors(markdown));
      }),
    );
  });

  test("asserts that heading ids are unique", () => {
    const forged = {
      version: 1,
      blocks: [heading("a", 2, "x"), heading("a", 2, "y")],
    } as unknown as Doc;
    expect(() => outline(forged)).toThrow(/unique/);
  });
});
