import { expect, test } from "bun:test";
import { validDoc } from "@myblog/blocks/doc.arbitrary";
import { fromEditor, toEditor } from "@myblog/blocks/editor";
import { MAX_DEPTH, MAX_TEXT_CHARS, parseDoc } from "@myblog/blocks/parse";
import { Editor } from "@tiptap/core";
import * as commands from "@tiptap/pm/commands";
import type { NodeType, Node as ProseNode } from "@tiptap/pm/model";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "@tiptap/pm/schema-list";
import {
  type Command,
  EditorState,
  NodeSelection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import * as tables from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";
import * as fc from "fast-check";
import { editorExtensions } from "./schema";

const empty = { type: "doc", content: [] };
const editor = new Editor({ element: null, extensions: editorExtensions, content: empty });
const { schema } = editor;
const plugins = editor.extensionManager.plugins;
const RUNS = Number(process.env.FC_RUNS ?? 300);

function type(name: string): NodeType {
  const found = schema.nodes[name];
  if (!found) throw new Error(`no node ${name}`);
  return found;
}

const paragraph = () => type("paragraph").create();
const cell = (name: string) => type(name).create(null, paragraph());
const INSERTS: Record<string, () => ProseNode> = {
  paragraph,
  heading: () => type("heading").create({ level: 3 }),
  bulletList: () => type("bulletList").create(null, type("listItem").create(null, paragraph())),
  orderedList: () => type("orderedList").create(null, type("listItem").create(null, paragraph())),
  taskList: () => type("taskList").create(null, type("taskItem").create(null, paragraph())),
  blockquote: () => type("blockquote").create({ cite: "who" }),
  callout: () => type("callout").create(null, paragraph()),
  codeBlock: () => type("codeBlock").create({ language: "ts" }, schema.text("a()")),
  image: () => type("image").create({ assetId: "a1" }),
  table: () =>
    type("table").create(null, [
      type("tableRow").create(null, [cell("tableHeader"), cell("tableHeader")]),
      type("tableRow").create(null, [cell("tableCell"), cell("tableCell")]),
    ]),
  embed: () => type("embed").create({ videoId: "v1", title: "t" }),
  horizontalRule: () => type("horizontalRule").create(),
  hardBreak: () => type("hardBreak").create(),
  note: () => type("note").create(),
};

const mark = (name: string, attrs?: Record<string, unknown>) => {
  const found = schema.marks[name];
  if (!found) throw new Error(`no mark ${name}`);
  return commands.toggleMark(found, attrs);
};

const paste: Command = (state, dispatch) => {
  const { from, to } = state.selection;
  let half = Math.floor((from + to) / 2);
  if (/[\uD800-\uDBFF]$/.test(state.doc.textBetween(Math.max(0, half - 1), half))) half += 1;
  let slice = state.doc.slice(from, to);
  const view = { state, dragging: null } as unknown as EditorView;
  for (const plugin of state.plugins) {
    slice = plugin.props.transformPasted?.call(plugin, slice, view, false) ?? slice;
  }
  dispatch?.(
    state.tr.setSelection(TextSelection.near(state.doc.resolve(half))).replaceSelection(slice),
  );
  return true;
};

const OPERATIONS: Record<string, Command> = {
  split: commands.splitBlock,
  splitItem: splitListItem(type("listItem")),
  splitTask: splitListItem(type("taskItem")),
  enter: commands.chainCommands(commands.liftEmptyBlock, commands.createParagraphNear),
  joinBackward: commands.joinBackward,
  joinForward: commands.joinForward,
  joinUp: commands.joinUp,
  joinDown: commands.joinDown,
  lift: commands.lift,
  liftItem: liftListItem(type("listItem")),
  liftTask: liftListItem(type("taskItem")),
  sinkItem: sinkListItem(type("listItem")),
  quote: commands.wrapIn(type("blockquote")),
  callout: commands.wrapIn(type("callout")),
  bullets: wrapInList(type("bulletList")),
  numbers: wrapInList(type("orderedList")),
  tasks: wrapInList(type("taskList")),
  heading: commands.setBlockType(type("heading"), { level: 2 }),
  toParagraph: commands.setBlockType(type("paragraph")),
  toCode: commands.setBlockType(type("codeBlock")),
  bold: mark("bold"),
  italic: mark("italic"),
  strike: mark("strike"),
  code: mark("code"),
  link: mark("link", { href: "/writing" }),
  remove: commands.deleteSelection,
  paste,
  rowBefore: tables.addRowBefore,
  rowAfter: tables.addRowAfter,
  columnBefore: tables.addColumnBefore,
  columnAfter: tables.addColumnAfter,
  dropRow: tables.deleteRow,
  dropColumn: tables.deleteColumn,
  merge: tables.mergeCells,
  headerRow: tables.toggleHeaderRow,
  headerColumn: tables.toggleHeaderColumn,
  headerCell: tables.toggleHeaderCell,
  align: tables.setCellAttr("align", "center"),
  ...Object.fromEntries(
    Object.entries(INSERTS).map(([name, make]): [string, Command] => [
      `insert ${name}`,
      (state, dispatch) => {
        dispatch?.(state.tr.replaceSelectionWith(make()));
        return true;
      },
    ]),
  ),
};

const step = fc.record({
  name: fc.constantFrom(...Object.keys(OPERATIONS)),
  from: fc.double({ min: 0, max: 1, noNaN: true }),
  to: fc.double({ min: 0, max: 1, noNaN: true }),
  shape: fc.constantFrom("text", "caret", "node", "cells"),
});

function selected(state: EditorState, a: number, b: number, shape: string): EditorState {
  const { doc } = state;
  const at = (part: number) => {
    const pos = Math.round(part * doc.content.size);
    const before = doc.textBetween(Math.max(0, pos - 1), pos);
    return /[\uD800-\uDBFF]$/.test(before) ? pos + 1 : pos;
  };
  const [from, to] = [at(a), at(b)].sort((x, y) => x - y) as [number, number];
  let selection = TextSelection.between(
    doc.resolve(from),
    doc.resolve(shape === "caret" ? from : to),
  );
  if (shape === "node") {
    const node = doc.resolve(from).nodeAfter;
    if (node && !node.isText) selection = NodeSelection.create(doc, from) as never;
  }
  if (shape === "cells") {
    const cells: number[] = [];
    doc.descendants((node, pos) => {
      if (node.type.spec.tableRole?.endsWith("cell")) cells.push(pos);
    });
    const first = cells[Math.floor(a * (cells.length - 1))];
    const last = cells[Math.floor(b * (cells.length - 1))];
    const table = (pos: number) => doc.resolve(pos).start(-1);
    if (first !== undefined && last !== undefined && table(first) === table(last)) {
      selection = tables.CellSelection.create(doc, first, last) as never;
    }
  }
  return state.apply(state.tr.setSelection(selection));
}

const REFUSALS = [new RegExp(`^blocks.*: nests deeper than ${MAX_DEPTH} levels$`)];

test("whatever the editor does, the result is a document or a named refusal", () => {
  fc.assert(
    fc.property(validDoc, fc.array(step, { minLength: 1, maxLength: 12 }), (raw, steps) => {
      const parsed = parseDoc(raw);
      if (!parsed.ok) throw new Error("validDoc must parse");
      const json = toEditor(parsed.doc, new Map([["n1", [{ type: "text", text: "n" }]]]));
      let state = EditorState.create({ doc: schema.nodeFromJSON(json), plugins });
      for (const { name, from, to, shape } of steps) {
        state = selected(state, from, to, shape);
        const before = state;
        let made: Transaction | undefined;
        try {
          OPERATIONS[name]?.(before, (tr) => {
            made = tr;
          });
        } catch {
          continue;
        }
        if (made) state = before.apply(made);
        state.doc.check();
        const result = fromEditor(state.doc.toJSON());
        if (result.ok) continue;
        const unexpected = result.problems
          .map(({ path, reason }) => `${path}: ${reason}`)
          .filter((line) => !REFUSALS.some((refusal) => refusal.test(line)));
        expect({ name, unexpected }).toEqual({ name, unexpected: [] });
      }
    }),
    { numRuns: RUNS },
  );
});

test("a pasted copy of a note becomes its own note, a cut one keeps its id", () => {
  const notes = new Map([["n1", [{ type: "text" as const, text: "aside" }]]]);
  const parsed = parseDoc({
    version: 1,
    blocks: [{ id: "p", type: "paragraph", content: [{ type: "note", noteId: "n1" }] }],
  });
  if (!parsed.ok) throw new Error("the fixture must parse");
  const doc = schema.nodeFromJSON(toEditor(parsed.doc, notes));
  let state = EditorState.create({ doc, plugins });
  const slice = state.doc.slice(1, 2);
  const view = () => ({ state, dragging: null }) as unknown as EditorView;
  const pasted = () =>
    plugins.reduce(
      (made, plugin) => plugin.props.transformPasted?.call(plugin, made, view(), false) ?? made,
      slice,
    );
  expect(pasted().content.firstChild?.attrs.noteId).toBeNull();
  state = state.apply(state.tr.replace(1, 1, pasted()));
  const both = fromEditor(state.doc.toJSON());
  expect(both.ok && both.notes.size).toBe(2);
  state = state.apply(state.tr.delete(1, state.doc.content.size - 1));
  expect(pasted().content.firstChild?.attrs.noteId).toBe("n1");
});

test("writing a note's text changes every reference to it", () => {
  const notes = new Map([
    ["a", [{ type: "note" as const, noteId: "b" }]],
    ["b", [{ type: "text" as const, text: "old" }]],
  ]);
  const ref = (noteId: string) => ({ type: "note" as const, noteId });
  const parsed = parseDoc({
    version: 1,
    blocks: [{ id: "p", type: "paragraph", content: [ref("a"), ref("b"), ref("b")] }],
  });
  if (!parsed.ok) throw new Error("the fixture must parse");
  const writer = new Editor({
    element: null,
    extensions: editorExtensions,
    content: toEditor(parsed.doc, notes),
  });
  writer.commands.setNoteContent("b", [{ type: "text", text: "new" }]);
  const result = fromEditor(writer.getJSON());
  expect(result.ok && [...result.notes.keys()].sort()).toEqual(["a", "b"]);
  expect(result.ok && result.notes.get("b")).toEqual([{ type: "text", text: "new" }]);
});

const nothing = new Map();

function writing(blocks: unknown[]) {
  const parsed = parseDoc({ version: 1, blocks });
  if (!parsed.ok) throw new Error("the fixture must parse");
  const doc = schema.nodeFromJSON(toEditor(parsed.doc, nothing));
  return EditorState.create({ doc, plugins, selection: TextSelection.atEnd(doc) });
}

const line = { id: "p", type: "paragraph", content: [{ type: "text", text: "x" }] };
const video = { id: "e", type: "embed", provider: "vimeo", videoId: "v", title: "t" };
const picture = { id: "i", type: "image", assetId: "a", alt: "", size: "text" };
const code = { id: "c", type: "code", language: null, code: "x" };

const reachable: [string, unknown[], (state: EditorState) => EditorState, string][] = [
  [
    "quoting too deep",
    [line],
    (start) => {
      let state = start;
      for (let i = 0; i < MAX_DEPTH; i++) {
        state = state.apply(state.tr.setSelection(TextSelection.atEnd(state.doc)));
        commands.wrapIn(type("blockquote"))(state, (tr) => {
          state = state.apply(tr);
        });
      }
      return state;
    },
    "nests deeper than",
  ],
  [
    "writing past the text limit",
    [line],
    (state) => state.apply(state.tr.insertText("a".repeat(MAX_TEXT_CHARS))),
    "blocks[0].content[0].text: passes",
  ],
  [
    "a link to a script",
    [line],
    (start) => {
      let state = start.apply(start.tr.setSelection(TextSelection.create(start.doc, 1, 2)));
      mark("link", { href: "javascript:alert(1)" })(state, (tr) => {
        state = state.apply(tr);
      });
      return state;
    },
    "blocks[0].content[0].href",
  ],
  [
    "an emptied video title",
    [video],
    (state) => state.apply(state.tr.setNodeAttribute(0, "title", "")),
    "blocks[0].title: must not be empty",
  ],
  [
    "a picture with no asset",
    [picture],
    (state) => state.apply(state.tr.setNodeAttribute(0, "assetId", "")),
    "blocks[0].assetId",
  ],
  [
    "a language with a space",
    [code],
    (state) => state.apply(state.tr.setNodeAttribute(0, "language", "a b")),
    "blocks[0].language",
  ],
];

test.each(reachable)("%s is refused by name", (_, blocks, change, expected) => {
  const state = change(writing(blocks));
  state.doc.check();
  const result = fromEditor(state.doc.toJSON());
  const lines = result.ok ? [] : result.problems.map((p) => `${p.path}: ${p.reason}`);
  expect(lines.join("\n")).toContain(expected);
});

function pasted(node: string, attribute: string, element: unknown): unknown {
  const extension = editor.extensionManager.attributes.find(
    (entry) => entry.type === node && entry.name === attribute,
  );
  return extension?.attribute.parseHTML?.(element as HTMLElement);
}

test("pasted HTML cannot bring an id or a language a document cannot hold", () => {
  const id = (value: string) => pasted("paragraph", "id", { getAttribute: () => value });
  expect([id("b1"), id("a b")]).toEqual(["b1", null]);
  const language = (name: string) =>
    pasted("codeBlock", "language", {
      firstElementChild: { classList: [`language-${name}`] },
    });
  expect([language("c++"), language("c#")]).toEqual(["c++", null]);
});

test("only addresses a document may link to are taken from pasted HTML", () => {
  const link = editor.extensionManager.extensions.find((entry) => entry.name === "link");
  const allowed = (url: string) => link?.options.isAllowedUri(url, {});
  for (const url of ["https://a.test/x", "mailto:a@example.com", "/writing", "#part"]) {
    expect(allowed(url)).toBe(true);
  }
  for (const url of ["javascript:alert(1)", "//a.test", "tel:1", "ftp://a.test", "x/y"]) {
    expect(allowed(url)).toBe(false);
  }
});
