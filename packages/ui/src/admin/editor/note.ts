import { type JSONContent, mergeAttributes, Node } from "@tiptap/core";
import { Fragment, type Node as ProseNode, Slice } from "@tiptap/pm/model";
import { Plugin, type Transaction } from "@tiptap/pm/state";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    note: {
      setNoteContent: (noteId: string, content: JSONContent[]) => ReturnType;
    };
  }
}

function parsed(value: string | null): unknown {
  try {
    return JSON.parse(value ?? "null");
  } catch {
    return null;
  }
}

function retext(content: JSONContent[] | null, noteId: string, next: JSONContent[]) {
  return (
    content?.map((node): JSONContent => {
      if (node.type !== "note" || !node.attrs) return node;
      const { noteId: id, content: inner } = node.attrs;
      const own = id === noteId && inner ? next : retext(inner, noteId, next);
      return { ...node, attrs: { ...node.attrs, content: own } };
    }) ?? null
  );
}

function has(doc: ProseNode, noteId: string): boolean {
  let found = false;
  doc.descendants((node) => {
    found ||= node.type.name === "note" && node.attrs.noteId === noteId;
    return !found;
  });
  return found;
}

function tidy(tr: Transaction): Transaction {
  tr.doc.descendants((node, pos) => {
    const type = node.type.name;
    if (type !== "note" && type !== "hardBreak") return true;
    for (const mark of node.marks) {
      if (mark.type.name !== "link") tr.removeNodeMark(pos, mark);
    }
    if (type === "note" && node.attrs.noteId === null && node.attrs.content === null) {
      tr.setNodeAttribute(pos, "content", []);
    }
    return false;
  });
  return tr;
}

/**
 * A side note reference. It carries its note's text in an attribute, so the
 * text is copied and deleted with it. A pasted copy of a note the document
 * still holds loses its id and becomes a note of its own. A moved one keeps it.
 */
export const Note = Node.create({
  name: "note",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({
    noteId: {
      default: null,
      parseHTML: (element) => element.getAttribute("data-note-id"),
      renderHTML: ({ noteId }) => (noteId === null ? {} : { "data-note-id": noteId }),
    },
    content: {
      default: null,
      parseHTML: (element) => parsed(element.getAttribute("data-note-content")),
      renderHTML: ({ content }) => ({ "data-note-content": JSON.stringify(content) }),
    },
  }),
  parseHTML: () => [{ tag: "sup[data-note-content]" }],
  renderHTML: ({ HTMLAttributes }) => ["sup", mergeAttributes(HTMLAttributes)],
  addCommands() {
    return {
      setNoteContent:
        (noteId, content) =>
        ({ tr }) => {
          tr.doc.descendants((node, pos) => {
            if (node.type !== this.type) return true;
            const own =
              node.attrs.noteId === noteId && node.attrs.content !== null
                ? content
                : retext(node.attrs.content, noteId, content);
            tr.setNodeAttribute(pos, "content", own);
            return false;
          });
          return true;
        },
    };
  },
  addProseMirrorPlugins() {
    const type = this.type;
    return [
      new Plugin({
        appendTransaction: (transactions, _, state) => {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          const tr = tidy(state.tr);
          return tr.docChanged ? tr : null;
        },
        props: {
          transformPasted(slice, view) {
            if (view.dragging?.move) return slice;
            const fresh = (node: ProseNode): ProseNode => {
              if (node.type === type) {
                const { noteId, content } = node.attrs;
                if (content === null || !has(view.state.doc, noteId)) return node;
                return type.create({ noteId: null, content }, null, node.marks);
              }
              if (node.isLeaf) return node;
              return node.copy(Fragment.from(node.content.content.map(fresh)));
            };
            const content = Fragment.from(slice.content.content.map(fresh));
            return new Slice(content, slice.openStart, slice.openEnd);
          },
        },
      }),
    ];
  },
});
