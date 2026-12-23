import type { Editor } from "@tiptap/core";
import type { Node as ProseNode } from "@tiptap/pm/model";
import { NodeSelection } from "@tiptap/pm/state";

export type At = { readonly pos: number; readonly attrs: Readonly<Record<string, unknown>> };

export type Context = {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly code: boolean;
  readonly heading: boolean;
  readonly quoted: boolean;
  readonly link: string | null;
  readonly picture: At | null;
  readonly video: At | null;
  readonly note: At | null;
  readonly codeBlock: At | null;
  readonly callout: At | null;
  readonly quote: At | null;
  readonly table: { readonly align: string | null; readonly column: number } | null;
};

const at = (pos: number, node: ProseNode): At => ({ pos, attrs: node.attrs });

function selected(editor: Editor, name: string): At | null {
  const { selection } = editor.state;
  if (!(selection instanceof NodeSelection) || selection.node.type.name !== name) return null;
  return at(selection.from, selection.node);
}

function around(editor: Editor, name: string): At | null {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name === name) return at($from.before(depth), node);
  }
  return null;
}

function cell(editor: Editor): Context["table"] {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 1; depth -= 1) {
    if (!/^table(Cell|Header)$/.test($from.node(depth).type.name)) continue;
    const column = $from.index(depth - 1);
    const header = $from.node(depth - 2).firstChild?.maybeChild(column);
    return { align: header?.attrs.align ?? null, column };
  }
  return null;
}

/** What is at the cursor: which tools are on and which block's settings to show. */
export function contextOf(editor: Editor): Context {
  return {
    bold: editor.isActive("bold"),
    italic: editor.isActive("italic"),
    code: editor.isActive("code"),
    heading: editor.isActive("heading"),
    quoted: editor.isActive("blockquote"),
    link: editor.isActive("link") ? String(editor.getAttributes("link").href) : null,
    picture: selected(editor, "image"),
    video: selected(editor, "embed"),
    note: selected(editor, "note"),
    codeBlock: around(editor, "codeBlock"),
    callout: around(editor, "callout"),
    quote: around(editor, "blockquote"),
    table: cell(editor),
  };
}
