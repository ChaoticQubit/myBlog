import type { Editor, JSONContent } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { BlockKind } from "./menu";

/** What a menu entry needs that only the screen around the text can ask for. */
export type Panel = "link" | "video" | "picture" | "newNote";

const paragraph: JSONContent = { type: "paragraph" };

function holding(type: string, attrs?: Record<string, unknown>): JSONContent {
  return { type, ...(attrs ? { attrs } : {}), content: [paragraph] };
}

const table = (): JSONContent => {
  const row = (type: string): JSONContent => ({
    type: "tableRow",
    content: [holding(type), holding(type), holding(type)],
  });
  return {
    type: "table",
    content: [row("tableHeader"), row("tableCell"), row("tableCell")],
  };
};

const EMPTY: Partial<Record<BlockKind, () => JSONContent>> = {
  heading2: () => ({ type: "heading", attrs: { level: 2 } }),
  heading3: () => ({ type: "heading", attrs: { level: 3 } }),
  heading4: () => ({ type: "heading", attrs: { level: 4 } }),
  bulletList: () => ({ type: "bulletList", content: [holding("listItem")] }),
  orderedList: () => ({ type: "orderedList", content: [holding("listItem")] }),
  taskList: () => ({ type: "taskList", content: [holding("taskItem", { checked: false })] }),
  blockquote: () => holding("blockquote"),
  note: () => holding("callout", { tone: "note" }),
  tip: () => holding("callout", { tone: "tip" }),
  warning: () => holding("callout", { tone: "warning" }),
  codeBlock: () => ({ type: "codeBlock" }),
  table,
  divider: () => ({ type: "horizontalRule" }),
};

/**
 * Puts a block at `at`: in place of an empty paragraph there, else after the nearest block
 * that may be followed by one. The cursor goes into it, or past a block that holds no text.
 */
export function insertBlock(editor: Editor, json: JSONContent, at?: number): void {
  const { state, view } = editor;
  const node = state.schema.nodeFromJSON(json);
  const $at = at === undefined ? state.selection.$to : state.doc.resolve(at);
  const tr = state.tr;
  let start = -1;
  if ($at.depth === 0) start = $at.pos;
  for (let depth = $at.depth; depth > 0 && start < 0; depth -= 1) {
    const parent = $at.node(depth - 1);
    const index = $at.index(depth - 1);
    const own = $at.node(depth);
    const empty = own.type.name === "paragraph" && own.content.size === 0;
    if (empty && parent.canReplaceWith(index, index + 1, node.type)) {
      start = $at.before(depth);
      tr.replaceWith(start, $at.after(depth), node);
    } else if (parent.canReplaceWith(index + 1, index + 1, node.type)) {
      start = $at.after(depth);
      tr.insert(start, node);
    }
  }
  if (start < 0) return;
  if ($at.depth === 0) tr.insert(start, node);
  if (node.isTextblock) tr.setSelection(TextSelection.create(tr.doc, start + 1));
  else if (node.content.size > 0) tr.setSelection(TextSelection.near(tr.doc.resolve(start + 1), 1));
  else {
    const after = start + node.nodeSize;
    if (after >= tr.doc.content.size) {
      tr.insert(after, state.schema.nodes.paragraph?.create() ?? []);
    }
    if (node.type.name === "horizontalRule") {
      tr.setSelection(TextSelection.near(tr.doc.resolve(after), 1));
    } else tr.setSelection(NodeSelection.create(tr.doc, start));
  }
  view.dispatch(tr.scrollIntoView());
}

/** For a choice made before the text was ever touched: an empty line after everything. */
export function newLastLine(editor: Editor): void {
  const { doc } = editor.state;
  const last = doc.lastChild;
  if (last?.type.name !== "paragraph" || last.content.size > 0) {
    insertBlock(editor, paragraph, doc.content.size);
  }
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
}

function turnInto(editor: Editor, kind: BlockKind): boolean {
  const chain = editor.chain().focus();
  switch (kind) {
    case "heading2":
      return chain.setNode("heading", { level: 2 }).run();
    case "heading3":
      return chain.setNode("heading", { level: 3 }).run();
    case "heading4":
      return chain.setNode("heading", { level: 4 }).run();
    case "bulletList":
      return chain.toggleList("bulletList", "listItem").run();
    case "orderedList":
      return chain.toggleList("orderedList", "listItem").run();
    case "taskList":
      return chain.toggleList("taskList", "taskItem").run();
    case "blockquote":
      return chain.wrapIn("blockquote").run();
    case "note":
    case "tip":
    case "warning":
      return editor.isActive("callout")
        ? chain.updateAttributes("callout", { tone: kind }).run()
        : chain.wrapIn("callout", { tone: kind }).run();
    default:
      return false;
  }
}

/** Where a side note goes: after the chosen words, or at the cursor. */
export function addNote(editor: Editor): void {
  const { state, view } = editor;
  const { $to } = state.selection;
  const type = state.schema.nodes.note;
  if (!type || !$to.parent.canReplaceWith($to.index(), $to.index(), type)) return;
  const tr = state.tr.insert($to.pos, type.create({ noteId: null, content: [] }));
  view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, $to.pos)));
}

/** Carries out a menu entry at the cursor. `open` asks the screen for what is still missing. */
export function apply(editor: Editor, kind: BlockKind, open: (panel: Panel) => void): void {
  editor.commands.focus(null, { scrollIntoView: false });
  if (kind === "link" || kind === "video" || kind === "picture") {
    open(kind);
    return;
  }
  if (kind === "sideNote") {
    addNote(editor);
    open("newNote");
    return;
  }
  const { $from } = editor.state.selection;
  const plainText = $from.parent.type.name === "paragraph" && $from.parent.content.size === 0;
  const keepsText = kind !== "codeBlock" && kind !== "table" && kind !== "divider";
  const inCell = editor.isActive("table");
  if (!inCell && (keepsText || plainText) && turnInto(editor, kind)) return;
  const made = EMPTY[kind];
  if (made) insertBlock(editor, made());
}
