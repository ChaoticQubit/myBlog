import { expect, test } from "bun:test";
import { isDeepStrictEqual } from "node:util";
import { validDoc, validInlines } from "@myblog/blocks/doc.arbitrary";
import { canonical, fromEditor, toEditor } from "@myblog/blocks/editor";
import type { Notes } from "@myblog/blocks/from-markdown";
import { type Doc, type Inline, walk } from "@myblog/blocks/model";
import { outline } from "@myblog/blocks/outline";
import { parseDoc } from "@myblog/blocks/parse";
import { DocView } from "@myblog/blocks/render";
import { getSchema } from "@tiptap/core";
import * as fc from "fast-check";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { editorExtensions } from "./schema";

const schema = getSchema(editorExtensions);
const RUNS = Number(process.env.FC_RUNS ?? 300);

function cites(content: readonly Inline[]): string[] {
  return content.flatMap((inline) => {
    if (inline.type === "note") return [inline.noteId];
    return inline.type === "link" ? cites(inline.content) : [];
  });
}

const essay = fc
  .tuple(validDoc, fc.array(fc.tuple(validInlines, fc.option(fc.nat())), { maxLength: 8 }))
  .map(([raw, texts]) => {
    const parsed = parseDoc(raw);
    if (!parsed.ok) throw new Error("validDoc must parse");
    const ids = new Set<string>();
    for (const visit of walk(parsed.doc.blocks)) {
      if (visit.kind === "inline") for (const id of cites(visit.content)) ids.add(id);
    }
    const notes = new Map<string, Inline[]>();
    [...ids].forEach((id, i) => {
      const [content, other] = texts[i % (texts.length || 1)] ?? [];
      if (!content) return;
      const all = [...ids, "deep"];
      const nested: Inline[] =
        other === null || other === undefined
          ? []
          : [{ type: "note", noteId: all[other % all.length] as string }];
      notes.set(id, structuredClone([...(content as Inline[]), ...nested]));
    });
    if (notes.size > 0) notes.set("deep", [{ type: "text", text: "deep" }]);
    return { doc: parsed.doc, notes: notes as Notes };
  });

const INLINE_TAGS = /^<\/?(a|strong|em|del|code)[\s>]/;

function flat(html: string): string {
  const open: string[] = [];
  let out = "";
  for (const token of html.match(/<[^>]*>|[^<]/g) ?? []) {
    if (!INLINE_TAGS.test(token))
      out += token.startsWith("<") ? token : `${open.join("")}${token};`;
    else if (token.startsWith("</")) open.pop();
    else open.push(token);
  }
  return out;
}

function html(doc: Doc, notes: Notes): string {
  return renderToStaticMarkup(
    createElement(DocView, {
      doc,
      outline: outline(doc),
      notes: [...notes].map(([id, content]) => ({ id, content })),
    }),
  );
}

function loaded(doc: Doc, notes: Notes) {
  const node = schema.nodeFromJSON(toEditor(doc, notes));
  node.check();
  return node;
}

test("any document survives the editor and renders the same", () => {
  fc.assert(
    fc.property(essay, ({ doc, notes }) => {
      const result = fromEditor(loaded(doc, notes).toJSON());
      if (!result.ok) throw new Error(JSON.stringify(result.problems.slice(0, 3)));
      const expected = canonical(doc, notes);
      expect(result.doc).toStrictEqual(expected.doc);
      expect(isDeepStrictEqual(result.notes, expected.notes)).toBe(true);
      expect(flat(html(result.doc, result.notes))).toBe(flat(html(doc, notes)));
    }),
    { numRuns: RUNS },
  );
});
