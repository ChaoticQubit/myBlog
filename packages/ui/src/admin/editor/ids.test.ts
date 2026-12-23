import { expect, test } from "bun:test";
import { validDoc } from "@myblog/blocks/doc.arbitrary";
import { type EditorJson, fromEditor, toEditor } from "@myblog/blocks/editor";
import { parseDoc } from "@myblog/blocks/parse";
import { getSchema, type JSONContent } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import * as fc from "fast-check";
import { identify } from "./ids";
import { editorExtensions } from "./schema";

const schema = getSchema(editorExtensions);
const state = (json: JSONContent) => EditorState.create({ doc: schema.nodeFromJSON(json) });

function identified(json: JSONContent) {
  const before = state(json);
  const tr = identify(before.tr);
  return { changed: tr.docChanged, json: tr.doc.toJSON() as JSONContent };
}

function read(json: JSONContent) {
  const result = fromEditor(json);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return { blocks: result.doc.blocks, notes: [...result.notes] };
}

const text = (value: string): JSONContent => ({ type: "text", text: value });
const paragraph = (value: string, id: string | null = null): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content: [text(value)],
});
const note = (noteId: string | null, content: JSONContent[] | null): JSONContent => ({
  type: "note",
  attrs: { noteId, content },
});

test("gives every block and note the ids the server would otherwise invent each save", () => {
  const item = { type: "listItem", content: [paragraph("lead"), paragraph("more")] };
  const made = identified({
    type: "doc",
    content: [
      paragraph("one", "b1"),
      paragraph("two", "b1"),
      { type: "bulletList", attrs: { id: null }, content: [item] },
      { type: "paragraph", content: [note(null, [text("a"), note(null, [text("b")])])] },
      { type: "blockquote", content: [paragraph("said")] },
    ],
  });
  expect(made.changed).toBe(true);
  expect(read(made.json)).toEqual(read(made.json));
  const [first, second, list, noted] = made.json.content ?? [];
  expect(first?.attrs?.id).toBe("b1");
  expect(second?.attrs?.id).toMatch(/^b[0-9a-f]{12}$/);
  expect(list?.attrs?.id).toMatch(/^b[0-9a-f]{12}$/);
  const [lead, more] = list?.content?.[0]?.content ?? [];
  expect(lead?.attrs?.id).toBeNull();
  expect(more?.attrs?.id).toMatch(/^b[0-9a-f]{12}$/);
  const outer = noted?.content?.[0]?.attrs;
  expect(outer?.noteId).toMatch(/^n[0-9a-f]{12}$/);
  expect(outer?.content?.[1]?.attrs?.noteId).toMatch(/^n[0-9a-f]{12}$/);
});

test("gives a second note that reuses an id with other words an id of its own", () => {
  const made = identified({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          note("n1", [text("a")]),
          note("n1", [text("a")]),
          note("n1", [text("b")]),
          note("n1", null),
        ],
      },
    ],
  });
  const ids = made.json.content?.[0]?.content?.map((each) => each.attrs?.noteId) ?? [];
  expect([ids[0], ids[1], ids[3]]).toEqual(["n1", "n1", "n1"]);
  expect(ids[2]).toMatch(/^n[0-9a-f]{12}$/);
});

test("changes nothing in a document the server wrote", () => {
  fc.assert(
    fc.property(validDoc, (raw) => {
      const parsed = parseDoc(raw);
      if (!parsed.ok) throw new Error("validDoc must parse");
      const json: EditorJson = toEditor(parsed.doc, new Map());
      expect(identified(json).changed).toBe(false);
    }),
    { numRuns: Number(process.env.FC_RUNS ?? 200) },
  );
});

test("changes nothing where notes are cited twice and inside one another", () => {
  const cite = (noteId: string) => ({ type: "note" as const, noteId });
  const word = { type: "text" as const, text: "a" };
  const parsed = parseDoc({
    version: 1,
    blocks: [{ id: "b1", type: "paragraph", content: [cite("x"), cite("y"), cite("x")] }],
  });
  if (!parsed.ok) throw new Error("must parse");
  const notes = new Map([
    ["x", [word, cite("y"), cite("z")]],
    ["y", [word]],
    ["z", [word, cite("x")]],
  ]);
  expect(identified(toEditor(parsed.doc, notes)).changed).toBe(false);
});
