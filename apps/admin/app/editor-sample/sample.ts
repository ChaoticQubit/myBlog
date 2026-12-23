import type { Block, BlockId, Doc, Inline } from "@myblog/blocks/model";

export type Sample = { readonly doc: Doc; readonly notes: Map<string, readonly Inline[]> };

const id = (name: string) => `b-${name}` as BlockId;
const words = (text: string): Inline[] => [{ type: "text", text }];
const paragraph = (name: string, content: Inline[]): Block => ({
  id: id(name),
  type: "paragraph",
  content,
});

const doc = (blocks: Block[], notes: [string, readonly Inline[]][] = []): Sample => ({
  doc: { version: 1, blocks },
  notes: new Map(notes),
});

const mock = () =>
  doc([
    paragraph("one", [
      { type: "text", text: "Hello " },
      { type: "text", text: "bold", marks: ["bold"] },
      { type: "text", text: " and " },
      { type: "text", text: "code", marks: ["code"] },
      { type: "text", text: "." },
    ]),
    {
      id: id("two"),
      type: "quote",
      children: [paragraph("three", words("quoted <b>x</b>"))],
    },
  ]);

const full = () =>
  doc(
    [
      paragraph("lead", [
        { type: "text", text: "A paragraph with a " },
        { type: "link", href: "https://example.com/reading", content: words("link") },
        { type: "text", text: " and a note" },
        { type: "note", noteId: "n-one" },
        { type: "text", text: "." },
      ]),
      { id: id("head"), type: "heading", level: 2, content: words("A heading") },
      {
        id: id("list"),
        type: "list",
        style: "bullet",
        items: [{ content: words("First point"), children: [] }],
      },
      { id: id("tasks"), type: "tasks", items: [{ checked: true, content: words("Done thing") }] },
      {
        id: id("box"),
        type: "callout",
        tone: "tip",
        children: [paragraph("boxed", words("A tip."))],
      },
      { id: id("code"), type: "code", language: "ts", code: "const one = 1;" },
      {
        id: id("table"),
        type: "table",
        align: [null, "right"],
        header: [words("Name"), words("Count")],
        rows: [[words("Pears"), words("3")]],
      },
      {
        id: id("video"),
        type: "embed",
        provider: "youtube",
        videoId: "aqz-KE-bpKQ",
        title: "A short film",
      },
      { id: id("rule"), type: "divider" },
      paragraph("last", words("The end.")),
    ],
    [["n-one", words("Words in the margin.")]],
  );

const bare = () =>
  doc([
    paragraph("top", words("Before.")),
    { id: id("list"), type: "list", style: "bullet", items: [] },
    { id: id("quote"), type: "quote", children: [] },
    { id: id("box"), type: "callout", tone: "note", children: [] },
    { id: id("tasks"), type: "tasks", items: [] },
  ]);

const long = (paragraphs: number) => () => {
  const sentence = "The river kept its own slow count of the summer and told nobody about it. ";
  return doc(
    Array.from({ length: paragraphs }, (_, at) =>
      paragraph(`p${at}`, words(sentence.repeat(5).slice(0, 390))),
    ),
  );
};

const twice = () =>
  doc(
    [
      paragraph("one", [
        { type: "text", text: "Cited here" },
        { type: "note", noteId: "n-one" },
        { type: "text", text: " and here" },
        { type: "note", noteId: "n-one" },
      ]),
    ],
    [["n-one", words("Old words.")]],
  );

export const SAMPLES: Readonly<Record<string, () => Sample>> = {
  mock,
  full,
  bare,
  twice,
  line: () => doc([paragraph("one", words("One line."))]),
  empty: () => doc([]),
  normal: long(12),
  large: long(510),
};
