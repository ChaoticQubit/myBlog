"use client";

import { type Editor, Extension, type JSONContent } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { useCallback, useEffect, useRef, useState } from "react";
import { useUploads } from "../PictureLibrary";

export const LEFT_OUT =
  "A picture in what you pasted was left out; to add it, copy the picture itself and paste it.";
export const NOT_A_PICTURE = "Only pictures can be added that way.";

type Change = { add: { keys: readonly number[]; pos: number } } | { done: number };

const anchorsKey = new PluginKey<DecorationSet>("uploadAnchors");

function marker(): HTMLElement {
  const made = document.createElement("span");
  made.className = "ed-adding";
  made.textContent = "Adding picture";
  return made;
}

/** Holds the place of each picture still being sent. The document itself holds nothing of it. */
export const uploadAnchors = Extension.create({
  name: "uploadAnchors",
  addProseMirrorPlugins: () => [
    new Plugin<DecorationSet>({
      key: anchorsKey,
      state: {
        init: () => DecorationSet.empty,
        apply: (tr, set) => {
          const mapped = set.map(tr.mapping, tr.doc);
          const change: Change | undefined = tr.getMeta(anchorsKey);
          if (!change) return mapped;
          if ("done" in change) {
            return mapped.remove(
              mapped.find(undefined, undefined, (s) => s.upload === change.done),
            );
          }
          const { keys, pos } = change.add;
          return mapped.add(
            tr.doc,
            keys.map((key) => Decoration.widget(pos, marker, { upload: key, side: 1 })),
          );
        },
      },
      props: {
        decorations: (state) => anchorsKey.getState(state),
      },
    }),
  ],
});

/**
 * Puts a picture that has arrived where it was pasted: over an empty line, else after the
 * block there. The owner's cursor stays where they are now.
 */
function place(view: EditorView, key: number, json: JSONContent): void {
  const [anchor] =
    anchorsKey.getState(view.state)?.find(undefined, undefined, (s) => s.upload === key) ?? [];
  if (!anchor) return;
  const { state } = view;
  const node = state.schema.nodeFromJSON(json);
  const paragraph = state.schema.nodes.paragraph;
  const $at = state.doc.resolve(anchor.from);
  const tr = state.tr.setMeta(anchorsKey, { done: key });
  let start = $at.depth === 0 ? $at.pos : -1;
  if (start >= 0) tr.insert(start, node);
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
  if (start < 0 || !paragraph) return;
  const after = start + node.nodeSize;
  const onIt = tr.selection instanceof NodeSelection && tr.selection.from === start;
  const wasThere = state.selection.from >= anchor.from - 1 && state.selection.to <= anchor.from + 1;
  if (onIt || wasThere) {
    if (!tr.doc.resolve(after).nodeAfter?.isTextblock) tr.insert(after, paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
  }
  const later = anchorsKey.getState(state)?.find(anchor.from, anchor.from) ?? [];
  view.dispatch(tr);
  for (const each of later) {
    if (each.spec.upload === key) continue;
    const move = view.state.tr.setMeta(anchorsKey, { done: each.spec.upload });
    view.dispatch(move);
    view.dispatch(
      view.state.tr.setMeta(anchorsKey, { add: { keys: [each.spec.upload], pos: after } }),
    );
  }
}

const imagesIn = (data: DataTransfer) =>
  Array.from(data.files).filter((file) => file.type.startsWith("image/"));

/** A style sheet in pasted HTML is of no use here, and parsing one breaks the page's policy. */
const unstyled = (html: string) => html.replace(/<style\b[\s\S]*?<\/style\s*>/gi, "");

function hasWords(data: DataTransfer): boolean {
  if (data.getData("text/plain").trim() !== "") return true;
  const html = unstyled(data.getData("text/html"));
  if (html === "") return false;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  return (parsed.body.textContent ?? "").trim() !== "";
}

/**
 * Pasting and dropping picture files: each is sent through the library's uploader and lands
 * in the text only once it is stored. Addresses of pictures inside pasted HTML are dropped.
 */
export function usePictures(
  editor: Editor | null,
  { uploadUrl, onStored }: { uploadUrl: string; onStored: () => void },
  describe: (id: string) => { alt: string; caption: string | null },
) {
  const queue = useUploads(uploadUrl, onStored);
  const [notice, setNotice] = useState("");
  const latest = useRef({ add: queue.add, describe });
  latest.current = { add: queue.add, describe };

  const send = useCallback((view: EditorView, files: File[], pos: number) => {
    setNotice("");
    const keys = latest.current.add(files);
    view.dispatch(view.state.tr.setMeta(anchorsKey, { add: { keys, pos } }));
  }, []);

  useEffect(() => {
    if (!editor) return;
    for (const upload of queue.uploads) {
      if (upload.state === "waiting" || upload.state === "sending") continue;
      if (upload.state === "working") continue;
      const anchored = anchorsKey
        .getState(editor.state)
        ?.find(undefined, undefined, (spec) => spec.upload === upload.key).length;
      if (!anchored) continue;
      if ((upload.state === "added" || upload.state === "there") && upload.id) {
        const attrs = { assetId: upload.id, size: "text", ...latest.current.describe(upload.id) };
        place(editor.view, upload.key, { type: "image", attrs });
      } else {
        editor.view.dispatch(editor.state.tr.setMeta(anchorsKey, { done: upload.key }));
      }
    }
    const settled = queue.uploads.length > 0 && queue.uploads.every((u) => u.state === "added");
    if (settled) queue.dismiss();
  }, [editor, queue.uploads, queue.dismiss]);

  const paste = useCallback(
    (view: EditorView, event: ClipboardEvent) => {
      const data = event.clipboardData;
      if (!data) return false;
      const files = imagesIn(data);
      if (files.length === 0 || hasWords(data)) return false;
      send(view, files, view.state.selection.to);
      return true;
    },
    [send],
  );

  const drop = useCallback(
    (view: EditorView, event: DragEvent) => {
      const data = event.dataTransfer;
      if (!data || data.files.length === 0) return false;
      event.preventDefault();
      const files = imagesIn(data);
      if (files.length === 0) setNotice(NOT_A_PICTURE);
      else {
        const spot = view.posAtCoords({ left: event.clientX, top: event.clientY });
        send(view, files, spot?.pos ?? view.state.selection.to);
      }
      return true;
    },
    [send],
  );

  const clean = useCallback((html: string) => {
    const plain = unstyled(html);
    const parsed = new DOMParser().parseFromString(plain, "text/html");
    const strays = parsed.querySelectorAll("img, picture, svg image, input[type=image]");
    setNotice(strays.length > 0 ? LEFT_OUT : "");
    for (const each of strays) each.remove();
    for (const heading of parsed.body.querySelectorAll("h1")) {
      const lower = parsed.createElement("h2");
      lower.append(...heading.childNodes);
      heading.replaceWith(lower);
    }
    return strays.length > 0 || parsed.body.querySelector("h2") ? parsed.body.innerHTML : plain;
  }, []);

  return { ...queue, notice, setNotice, paste, drop, clean };
}
