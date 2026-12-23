"use client";

import type { Editor, JSONContent } from "@tiptap/core";
import { type FormEvent, type ReactNode, useState } from "react";
import { Button, Segmented, TextField } from "../parts";
import { insertBlock, type Panel } from "./actions";
import type { At, Context } from "./context";
import { linkable } from "./href";
import { NoteEditor } from "./NoteEditor";
import { readVideo, videoAddress } from "./video";

const LANGUAGE = /^[A-Za-z0-9_+-]*$/;
const BAD_LINK =
  "That address cannot be linked. Use a web address starting with https://, mailto: for email, a page of your site starting with /, or a heading starting with #.";

export type DockProps = {
  editor: Editor;
  context: Context;
  asked: Panel | null;
  onDone: () => void;
};

function set(editor: Editor, { pos }: At, name: string, value: unknown): void {
  editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, name, value));
}

function remove(editor: Editor): void {
  editor.chain().focus().deleteSelection().run();
}

function Panelled({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="ed-panel">
      <legend>{title}</legend>
      {children}
    </fieldset>
  );
}

function LinkPanel({ editor, context, onDone }: DockProps) {
  const current = context.link ?? "";
  const [address, setAddress] = useState(current);
  const [problem, setProblem] = useState("");
  const save = (event: FormEvent) => {
    event.preventDefault();
    const href = address.trim();
    if (!linkable(href)) return setProblem(BAD_LINK);
    const chain = editor.chain().focus();
    if (context.link !== null) chain.extendMarkRange("link").setLink({ href }).run();
    else if (!editor.state.selection.empty) chain.setLink({ href }).run();
    else {
      const marks = [{ type: "link", attrs: { href } }];
      chain.insertContent({ type: "text", text: href, marks }).run();
    }
    onDone();
  };
  return (
    <Panelled title="Link">
      <form className="ed-fields" onSubmit={save} noValidate>
        <TextField
          label="Address"
          value={address}
          inputMode="url"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus={context.link === null}
          problem={problem}
          onChange={(event) => {
            setAddress(event.target.value);
            setProblem("");
          }}
        />
        <div className="ed-actions">
          <Button type="submit">Save link</Button>
          {/^(https?|mailto):/i.test(current) && linkable(current) ? (
            <Button onClick={() => window.open(current, "_blank", "noopener,noreferrer")}>
              Open link
            </Button>
          ) : null}
          {context.link !== null ? (
            <Button
              kind="ghost"
              onClick={() => {
                editor.chain().focus().extendMarkRange("link").unsetLink().run();
                onDone();
              }}
            >
              Remove link
            </Button>
          ) : null}
        </div>
      </form>
    </Panelled>
  );
}

function VideoPanel({ editor, context, onDone }: DockProps) {
  const current = context.video;
  const [address, setAddress] = useState(() =>
    current ? videoAddress(current.attrs.provider as "youtube", String(current.attrs.videoId)) : "",
  );
  const [title, setTitle] = useState(String(current?.attrs.title ?? ""));
  const [problems, setProblems] = useState({ address: "", title: "" });
  const save = (event: FormEvent) => {
    event.preventDefault();
    const video = readVideo(address);
    const next = {
      address: video ? "" : "Paste the address of a public YouTube or Vimeo video.",
      title: title.trim() ? "" : "Give the video a title.",
    };
    setProblems(next);
    if (!video || next.title) return;
    const attrs = { ...video, title: title.trim() };
    if (current) {
      for (const [name, value] of Object.entries(attrs)) set(editor, current, name, value);
      editor.commands.focus();
    } else insertBlock(editor, { type: "embed", attrs });
    onDone();
  };
  return (
    <Panelled title="Video">
      <form className="ed-fields" onSubmit={save} noValidate>
        <TextField
          label="YouTube or Vimeo address"
          value={address}
          inputMode="url"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus={!current}
          problem={problems.address}
          onChange={(event) => setAddress(event.target.value)}
        />
        <TextField
          label="Video title"
          value={title}
          problem={problems.title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <div className="ed-actions">
          <Button type="submit">{current ? "Save video" : "Add video"}</Button>
          <Button kind="ghost" onClick={current ? () => remove(editor) : onDone}>
            {current ? "Remove video" : "Cancel"}
          </Button>
        </div>
      </form>
    </Panelled>
  );
}

function PicturePanel({ editor, picture }: { editor: Editor; picture: At }) {
  const { alt, caption, size } = picture.attrs;
  return (
    <Panelled title="Picture">
      <div className="ed-fields">
        <TextField
          label="Description"
          value={String(alt ?? "")}
          hint="Read aloud to people who cannot see the picture."
          onChange={(event) => set(editor, picture, "alt", event.target.value)}
        />
        <TextField
          label="Caption"
          value={String(caption ?? "")}
          onChange={(event) => set(editor, picture, "caption", event.target.value || null)}
        />
        <div className="ed-actions">
          <Segmented
            label="Picture width"
            options={[
              { value: "text", label: "Text width" },
              { value: "wide", label: "Wide" },
            ]}
            value={size === "wide" ? "wide" : "text"}
            onChange={(value) => set(editor, picture, "size", value)}
          />
          <Button kind="ghost" onClick={() => remove(editor)}>
            Remove picture
          </Button>
        </div>
      </div>
    </Panelled>
  );
}

function carried(editor: Editor, noteId: unknown): JSONContent[] {
  let found: JSONContent[] = [];
  const look = (node: { type?: unknown; attrs?: Record<string, unknown> }) => {
    const { noteId: id, content } = node.attrs ?? {};
    if (!Array.isArray(content)) return;
    if (id === noteId) found = content;
    else content.forEach(look);
  };
  editor.state.doc.descendants((node) => {
    if (node.type.name === "note") look({ attrs: node.attrs });
    return true;
  });
  return found;
}

function NotePanel({ editor, note, fresh }: { editor: Editor; note: At; fresh: boolean }) {
  const noteId = String(note.attrs.noteId);
  return (
    <Panelled title="Side note">
      <NoteEditor
        key={noteId}
        content={carried(editor, noteId)}
        focus={fresh}
        onChange={(content) => editor.commands.setNoteContent(noteId, content)}
      />
      <div className="ed-actions">
        <Button
          onClick={() =>
            editor
              .chain()
              .focus()
              .setTextSelection(note.pos + 1)
              .run()
          }
        >
          Done
        </Button>
        <Button kind="ghost" onClick={() => remove(editor)}>
          Remove note
        </Button>
      </div>
    </Panelled>
  );
}

function CodePanel({ editor, block }: { editor: Editor; block: At }) {
  const [language, setLanguage] = useState(String(block.attrs.language ?? ""));
  const problem = LANGUAGE.test(language) ? "" : "Use letters, numbers, +, - or _, with no spaces.";
  return (
    <Panelled title="Code block">
      <div className="ed-fields">
        <TextField
          label="Language"
          value={language}
          autoCapitalize="none"
          spellCheck={false}
          problem={problem}
          onChange={(event) => {
            const next = event.target.value;
            setLanguage(next);
            if (LANGUAGE.test(next)) set(editor, block, "language", next || null);
          }}
        />
        <TextField
          label="Caption"
          value={String(block.attrs.caption ?? "")}
          onChange={(event) => set(editor, block, "caption", event.target.value || null)}
        />
      </div>
    </Panelled>
  );
}

const TABLE_TOOLS = [
  ["Row above", "addRowBefore"],
  ["Row below", "addRowAfter"],
  ["Remove row", "deleteRow"],
  ["Column left", "addColumnBefore"],
  ["Column right", "addColumnAfter"],
  ["Remove column", "deleteColumn"],
  ["Remove table", "deleteTable"],
] as const;

function align(editor: Editor, column: number, value: string): void {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const table = $from.node(depth);
    if (table.type.name !== "table") continue;
    let pos = $from.start(depth) + 1;
    for (let at = 0; at < column; at += 1) pos += table.child(0).child(at).nodeSize;
    const next = value === "auto" ? null : value;
    editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, "align", next));
    return;
  }
}

function TablePanel({ editor, table }: { editor: Editor; table: NonNullable<Context["table"]> }) {
  return (
    <Panelled title="Table">
      <div className="ed-actions">
        {TABLE_TOOLS.map(([label, command]) => (
          <Button
            key={command}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => editor.chain().focus()[command]().run()}
          >
            {label}
          </Button>
        ))}
        <Segmented
          label="Column alignment"
          options={[
            { value: "auto", label: "Auto" },
            { value: "left", label: "Left" },
            { value: "center", label: "Centre" },
            { value: "right", label: "Right" },
          ]}
          value={table.align ?? "auto"}
          onChange={(value) => align(editor, table.column, value)}
        />
      </div>
    </Panelled>
  );
}

/**
 * The settings of whatever is at the cursor, along the foot of the sheet, so the text never
 * jumps when the cursor moves into a block that has them.
 */
export function Dock(props: DockProps) {
  const { editor, context, asked } = props;
  const linking = asked === "link" || context.link !== null;
  const videoing = asked === "video" || context.video !== null;
  const { picture, note, codeBlock, callout, quote, table } = context;
  if (!linking && !videoing && !picture && !note && !codeBlock && !callout && !quote && !table) {
    return null;
  }
  return (
    <section
      className="ed-dock"
      aria-label="Settings for what is selected"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        props.onDone();
        editor.commands.focus();
      }}
    >
      {linking ? <LinkPanel key={context.link ?? ""} {...props} /> : null}
      {videoing ? <VideoPanel key={context.video?.pos ?? "new"} {...props} /> : null}
      {picture ? <PicturePanel editor={editor} picture={picture} /> : null}
      {note ? <NotePanel editor={editor} note={note} fresh={asked === "newNote"} /> : null}
      {codeBlock ? <CodePanel key={codeBlock.pos} editor={editor} block={codeBlock} /> : null}
      {callout ? (
        <Panelled title="Box">
          <Segmented
            label="Kind of box"
            options={[
              { value: "note", label: "Note" },
              { value: "tip", label: "Tip" },
              { value: "warning", label: "Warning" },
            ]}
            value={String(callout.attrs.tone) as "note"}
            onChange={(tone) => set(editor, callout, "tone", tone)}
          />
        </Panelled>
      ) : null}
      {quote ? (
        <Panelled title="Quote">
          <TextField
            label="Who said it"
            value={String(quote.attrs.cite ?? "")}
            onChange={(event) => set(editor, quote, "cite", event.target.value || null)}
          />
        </Panelled>
      ) : null}
      {table ? <TablePanel editor={editor} table={table} /> : null}
    </section>
  );
}
