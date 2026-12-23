"use client";

import type { Editor } from "@tiptap/core";
import { type KeyboardEvent, type RefObject, useState } from "react";
import { nextTab } from "../parts";
import type { Context } from "./context";

const TOOLS = [
  { label: "Bold", on: "bold", run: (e: Editor) => e.chain().toggleBold().run() },
  { label: "Italic", on: "italic", run: (e: Editor) => e.chain().toggleItalic().run() },
  {
    label: "Heading",
    on: "heading",
    run: (e: Editor) => e.chain().toggleHeading({ level: 2 }).run(),
  },
  { label: "Quote", on: "quoted", run: (e: Editor) => e.chain().toggleBlockquote().run() },
  { label: "Code", on: "code", run: (e: Editor) => e.chain().toggleCode().run() },
] as const;

/**
 * The tools of the sheet, one tab stop with arrow keys between them. A pointer press leaves
 * the cursor in the text, a key press leaves it on the tool, and Escape goes back.
 */
export function Toolbar({
  editor,
  context,
  menuOpen,
  onAdd,
  barRef,
}: {
  editor: Editor | null;
  context: Context | null;
  menuOpen: boolean;
  onAdd: () => void;
  barRef: RefObject<HTMLDivElement | null>;
}) {
  const [stop, setStop] = useState(0);
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") editor?.commands.focus();
    const next = nextTab(stop, event.key, TOOLS.length + 1);
    if (next === null) return;
    event.preventDefault();
    setStop(next);
    barRef.current?.querySelectorAll("button")[next]?.focus();
  };
  const common = (at: number) => ({
    type: "button" as const,
    className: "adm-btn",
    "data-kind": "ghost",
    tabIndex: at === stop ? 0 : -1,
    onFocus: () => setStop(at),
    onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault(),
  });
  return (
    <div className="ed-tools" role="toolbar" aria-label="Formatting" ref={barRef} onKeyDown={move}>
      {TOOLS.map((tool, at) => (
        <button
          key={tool.label}
          {...common(at)}
          aria-pressed={context?.[tool.on] ?? false}
          onClick={() => editor && tool.run(editor)}
        >
          {tool.label}
        </button>
      ))}
      <button
        {...common(TOOLS.length)}
        aria-haspopup="listbox"
        aria-expanded={menuOpen}
        onClick={onAdd}
      >
        Add
      </button>
    </div>
  );
}
