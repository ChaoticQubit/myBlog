import { Extension } from "@tiptap/core";
import { dropCursor } from "@tiptap/pm/dropcursor";
import { gapCursor } from "@tiptap/pm/gapcursor";
import { history, redo, undo } from "@tiptap/pm/history";
import { keymap } from "@tiptap/pm/keymap";
import type { Node as ProseNode } from "@tiptap/pm/model";
import { Plugin, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { onlyLinkable } from "./href";
import { identity } from "./ids";

const EMPTIABLE: Record<string, { name: string; holds?: string }> = {
  bulletList: { name: "list", holds: "listItem" },
  orderedList: { name: "list", holds: "listItem" },
  taskList: { name: "list", holds: "taskItem" },
  blockquote: { name: "quote" },
  callout: { name: "box" },
};

function button(label: string, onPress: () => void): HTMLButtonElement {
  const made = document.createElement("button");
  made.type = "button";
  made.className = "adm-btn";
  made.textContent = label;
  made.addEventListener("click", onPress);
  return made;
}

function write(view: EditorView, at: number, holds: string | undefined): void {
  const { schema, tr } = view.state;
  const paragraph = schema.nodes.paragraph?.create();
  const made = holds ? schema.nodes[holds]?.create(null, paragraph) : paragraph;
  if (!made) return;
  tr.insert(at, made);
  view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(at), 1)));
  view.focus();
}

/** The stand-in for a list, quote or box holding nothing, where no cursor can go. */
function emptyBlock(node: ProseNode, view: EditorView, at: () => number | undefined) {
  const { name, holds } = EMPTIABLE[node.type.name] ?? { name: "block" };
  const box = document.createElement(holds ? "li" : "div");
  box.className = "ed-empty";
  box.contentEditable = "false";
  const words = document.createElement("span");
  words.textContent = `Empty ${name}`;
  box.append(
    words,
    button("Write here", () => {
      const inside = at();
      if (inside !== undefined) write(view, inside, holds);
    }),
    button(`Remove ${name}`, () => {
      const inside = at();
      if (inside === undefined) return;
      view.dispatch(view.state.tr.delete(inside - 1, inside + 1));
      view.focus();
    }),
  );
  return box;
}

const emptyBlocks = new Plugin({
  props: {
    decorations: ({ doc }) => {
      const found: Decoration[] = [];
      doc.descendants((node, pos) => {
        if (node.childCount === 0 && node.type.name in EMPTIABLE) {
          const widget = (view: EditorView, at: () => number | undefined) =>
            emptyBlock(node, view, at);
          const key = `empty-${node.type.name}`;
          found.push(Decoration.widget(pos + 1, widget, { key, stopEvent: () => true }));
        }
        if (node.type.name === "tableHeader" && node.textContent === "") {
          found.push(Decoration.node(pos, pos + node.nodeSize, { role: "cell" }));
        }
        if (node.type.name === "callout") {
          found.push(Decoration.node(pos, pos + node.nodeSize, { role: "note" }));
        }
        return !node.isTextblock;
      });
      const only = doc.childCount === 1 ? doc.firstChild : null;
      if (only?.type.name === "paragraph" && only.content.size === 0) {
        const hint = "Start writing, or type / to add something";
        found.push(Decoration.node(0, only.nodeSize, { "data-placeholder": hint }));
      }
      return DecorationSet.create(doc, found);
    },
  },
});

/** A document may hold no block at all, and then there is nowhere to type. */
export function neverBare(tr: Transaction): Transaction {
  const paragraph = tr.doc.type.schema.nodes.paragraph;
  if (tr.doc.childCount === 0 && paragraph) tr.insert(0, paragraph.create());
  return tr;
}

const filled = new Plugin({
  appendTransaction: (transactions, _, state) => {
    if (!transactions.some((tr) => tr.docChanged) || state.doc.childCount > 0) return null;
    return neverBare(state.tr);
  },
});

/** A click under the last block starts a new line there when that block holds no text. */
const below = new Plugin({
  props: {
    handleClick: (view, _, event) => {
      const { doc, schema } = view.state;
      const last = view.dom.lastElementChild;
      if (!last || event.clientY <= last.getBoundingClientRect().bottom) return false;
      if (doc.lastChild?.isTextblock) return false;
      const paragraph = schema.nodes.paragraph?.create();
      if (!paragraph) return false;
      const tr = view.state.tr.insert(doc.content.size, paragraph);
      view.dispatch(tr.setSelection(TextSelection.create(tr.doc, tr.doc.content.size - 1)));
      return true;
    },
  },
});

export type BehaviourOptions = {
  onLink: () => void;
  onToolbar: () => void;
  onSettings: () => void;
};

/** Undo, the cursor in places a plain cursor cannot go, and the ids the server would mint. */
export const behaviour = Extension.create<BehaviourOptions>({
  name: "behaviour",
  addKeyboardShortcuts() {
    return {
      "Mod-k": () => {
        this.options.onLink();
        return true;
      },
      "Alt-F9": () => {
        this.options.onSettings();
        return true;
      },
      "Alt-F10": () => {
        this.options.onToolbar();
        return true;
      },
    };
  },
  addProseMirrorPlugins: () => [
    history(),
    keymap({ "Mod-z": undo, "Shift-Mod-z": redo, "Mod-y": redo }),
    gapCursor(),
    dropCursor({ class: "ed-drop", color: false }),
    emptyBlocks,
    filled,
    below,
    identity,
    onlyLinkable,
  ],
});
