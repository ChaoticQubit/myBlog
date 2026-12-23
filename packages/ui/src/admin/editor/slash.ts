import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";

export type Slash = { readonly from: number; readonly query: string };

export const slashKey = new PluginKey<Slash | null>("slash");

const LONGEST = 24;

function typed(tr: Transaction, from: number): Slash | null {
  const { $from, empty } = tr.selection;
  if (!empty || $from.pos <= from || $from.parent.type.name === "codeBlock") return null;
  if (from < $from.start()) return null;
  const text = tr.doc.textBetween(from, $from.pos, "\n", "\n");
  if (!text.startsWith("/") || text.length > LONGEST || /\n|^\/\s|\s\s/.test(text)) return null;
  return { from, query: text.slice(1) };
}

/** Closes the menu and leaves what was typed. */
export const closeSlash = (tr: Transaction): Transaction => tr.setMeta(slashKey, "close");

/**
 * Follows a "/" typed at the start of a block or after a space, and the words typed after it.
 * A "/" already in the text does not open anything when the cursor passes it.
 */
export const slashCommand = Extension.create({
  name: "slashCommand",
  addProseMirrorPlugins: () => [
    new Plugin<Slash | null>({
      key: slashKey,
      state: {
        init: () => null,
        apply: (tr, open) => {
          const meta: unknown = tr.getMeta(slashKey);
          if (meta === "close") return null;
          if (typeof meta === "number") return typed(tr, meta);
          return open ? typed(tr, tr.mapping.map(open.from)) : null;
        },
      },
      props: {
        handleTextInput: (view, from, _to, text, deflt) => {
          if (text !== "/") return false;
          const $from = view.state.doc.resolve(from);
          const before = $from.parent.textBetween(0, $from.parentOffset, "\n", "\n");
          if (before !== "" && !/\s$/.test(before)) return false;
          view.dispatch(deflt().setMeta(slashKey, from));
          return true;
        },
      },
    }),
  ],
});
