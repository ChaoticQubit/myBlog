import type { JSONContent } from "@tiptap/core";
import type { Node as ProseNode } from "@tiptap/pm/model";
import { Plugin, type Transaction } from "@tiptap/pm/state";

/** A new block or note id in the form the server mints: a letter and twelve hex characters. */
export function mint(prefix: "b" | "n"): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return `${prefix}${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Whether the server keeps this block's id. It drops the one of a paragraph that is the
 * text of a list item, task or table cell.
 */
function named(node: ProseNode, parent: ProseNode | null, index: number): boolean {
  if (!("id" in node.attrs)) return false;
  switch (parent?.type.name) {
    case "listItem":
      return index > 0;
    case "taskItem":
    case "tableCell":
    case "tableHeader":
      return false;
    default:
      return true;
  }
}

type Seen = Map<string, string>;
type NoteAttrs = { noteId: string | null; content: JSONContent[] | null };

function claim({ noteId, content }: NoteAttrs, seen: Seen): NoteAttrs {
  if (content === null) return { noteId, content };
  const inner = content.map((node) =>
    node.type === "note" ? { ...node, attrs: claim(node.attrs as NoteAttrs, seen) } : node,
  );
  const words = JSON.stringify(inner);
  const taken = noteId === null || (seen.has(noteId) && seen.get(noteId) !== words);
  const id = taken ? mint("n") : noteId;
  seen.set(id, words);
  return { noteId: id, content: inner };
}

/**
 * Gives every block without an id, and the second of two that share one, a new id, and does
 * the same for notes, so that an autosave never sees the same paragraph as a new one.
 */
export function identify(tr: Transaction): Transaction {
  const blocks = new Set<string>();
  const notes: Seen = new Map();
  tr.doc.descendants((node, pos, parent, index) => {
    if (node.type.name === "note") {
      const attrs = node.attrs as NoteAttrs;
      const next = claim(attrs, notes);
      if (next.noteId !== attrs.noteId) tr.setNodeAttribute(pos, "noteId", next.noteId);
      if (JSON.stringify(next.content) !== JSON.stringify(attrs.content)) {
        tr.setNodeAttribute(pos, "content", next.content);
      }
      return false;
    }
    if (!named(node, parent, index)) return true;
    const { id } = node.attrs;
    if (id !== null && !blocks.has(id)) blocks.add(id);
    else {
      const made = mint("b");
      blocks.add(made);
      tr.setNodeAttribute(pos, "id", made);
    }
    return true;
  });
  return tr;
}

/** Keeps ids true after each change. An appended step belongs to the change it follows in undo. */
export const identity = new Plugin({
  appendTransaction: (transactions, _, state) => {
    if (!transactions.some((tr) => tr.docChanged)) return null;
    const tr = identify(state.tr);
    return tr.docChanged ? tr : null;
  },
});
