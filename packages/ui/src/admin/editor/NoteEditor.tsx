"use client";

import { Extension, type JSONContent, Node } from "@tiptap/core";
import { history, redo, undo } from "@tiptap/pm/history";
import { keymap } from "@tiptap/pm/keymap";
import { EditorContent, useEditor } from "@tiptap/react";
import { onlyLinkable } from "./href";
import { editorExtensions } from "./schema";

const INLINE = [
  "text",
  "paragraph",
  "hardBreak",
  "note",
  "link",
  "bold",
  "italic",
  "strike",
  "code",
];

const lines = Extension.create({
  name: "noteLines",
  addKeyboardShortcuts() {
    return { Enter: () => this.editor.commands.setHardBreak() };
  },
  addProseMirrorPlugins: () => [
    history(),
    keymap({ "Mod-z": undo, "Shift-Mod-z": redo }),
    onlyLinkable,
  ],
});

const NOTE_EXTENSIONS = [
  Node.create({ name: "doc", topNode: true, content: "paragraph+" }),
  ...editorExtensions.filter((each) => INLINE.includes(each.name)),
  lines,
];

function inlineOf(doc: JSONContent): JSONContent[] {
  return (doc.content ?? []).flatMap((paragraph, at) => [
    ...(at > 0 ? [{ type: "hardBreak" }] : []),
    ...(paragraph.content ?? []),
  ]);
}

/** The words of one side note, with the same bold, italic and links as the essay. */
export function NoteEditor({
  content,
  focus,
  onChange,
}: {
  content: JSONContent[];
  focus: boolean;
  onChange: (content: JSONContent[]) => void;
}) {
  const editor = useEditor({
    extensions: NOTE_EXTENSIONS,
    content: { type: "doc", content: [{ type: "paragraph", content }] },
    injectCSS: false,
    immediatelyRender: false,
    autofocus: focus ? "end" : false,
    editorProps: {
      attributes: {
        class: "ed-note",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": "Side note text",
      },
    },
    onUpdate: ({ editor: own }) => onChange(inlineOf(own.getJSON())),
  });
  return <EditorContent editor={editor} />;
}
