"use client";

import type { Editor, JSONContent } from "@tiptap/core";
import { EditorContent, ReactNodeViewRenderer, useEditor, useEditorState } from "@tiptap/react";
import {
  type CSSProperties,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { UploadList, useLibrary } from "../PictureLibrary";
import { PicturePicker } from "../PicturePicker";
import { apply, insertBlock, newLastLine, type Panel } from "./actions";
import { behaviour, neverBare } from "./behaviour";
import { contextOf } from "./context";
import { Dock } from "./Dock";
import { identify } from "./ids";
import { type Item, matching } from "./menu";
import { uploadAnchors, usePictures } from "./pictures";
import { MENU_ID, optionId, SlashMenu } from "./SlashMenu";
import { editorExtensions } from "./schema";
import { closeSlash, slashCommand, slashKey } from "./slash";
import { Toolbar } from "./Toolbar";
import { Pictures, PictureView, VideoView } from "./views";

export type Essay = { readonly title: string; readonly content: JSONContent };

const VIEWS = { image: PictureView, embed: VideoView };
const EXTENSIONS = editorExtensions.map((extension) => {
  const view = VIEWS[extension.name as keyof typeof VIEWS];
  return view ? extension.extend({ addNodeView: () => ReactNodeViewRenderer(view) }) : extension;
});

const REPORT_AFTER = 250;

/** Tells the caller of changes at most once in a short while, and at once when asked to. */
function useReport(onChange: (essay: Essay) => void) {
  const latest = useRef(onChange);
  latest.current = onChange;
  const title = useRef("");
  const source = useRef<Editor | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback(() => {
    if (timer.current === null || !source.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    latest.current({ title: title.current, content: source.current.getJSON() });
  }, []);
  const changed = useCallback(
    (editor: Editor) => {
      source.current = editor;
      timer.current ??= setTimeout(flush, REPORT_AFTER);
    },
    [flush],
  );
  useLayoutEffect(() => {
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [flush]);
  return { title, changed, flush };
}

type Menu = {
  readonly items: readonly Item[];
  readonly typed: boolean;
  readonly active: number;
  readonly spot: CSSProperties;
};

/**
 * The sheet an essay is written on: its title, the tools and the text. It reports each
 * change and never saves.
 */
export function EssayEditor({
  title: startTitle,
  content,
  onChange,
  listUrl = "/pictures/list",
  uploadUrl = "/pictures/upload",
  titled = true,
  label = "Essay",
}: {
  title: string;
  content: JSONContent;
  onChange: (essay: Essay) => void;
  listUrl?: string;
  uploadUrl?: string;
  titled?: boolean;
  label?: string;
}) {
  const [title, setTitle] = useState(startTitle);
  const titleId = useId();
  const [asked, setAsked] = useState<Panel | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [moved, setMoved] = useState({ query: "", to: 0 });
  const sheet = useRef<HTMLDivElement>(null);
  const titleBox = useRef<HTMLTextAreaElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  const report = useReport(onChange);
  report.title.current = title;

  const library = useLibrary(null, listUrl);
  const { reload } = library;
  useEffect(() => void reload(), [reload]);

  const keys = useRef<(event: globalThis.KeyboardEvent) => boolean>(() => false);
  const handlers = useRef<ReturnType<typeof usePictures> | null>(null);

  const editor = useEditor({
    extensions: [
      ...EXTENSIONS,
      behaviour.configure({
        onLink: () => setAsked("link"),
        onSettings: () =>
          sheet.current?.querySelector<HTMLElement>(".ed-dock :is(input, button)")?.focus(),
        onToolbar: () => bar.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus(),
      }),
      slashCommand,
      uploadAnchors,
    ],
    content,
    injectCSS: false,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: "ed-text",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
      },
      handleKeyDown: (_, event) => keys.current(event),
      handlePaste: (view, event) => handlers.current?.paste(view, event) ?? false,
      handleDrop: (view, event) => handlers.current?.drop(view, event) ?? false,
      transformPastedHTML: (html) => handlers.current?.clean(html) ?? html,
    },
    onCreate: ({ editor: own }) => {
      const tr = identify(neverBare(own.state.tr));
      if (tr.docChanged)
        own.view.dispatch(tr.setMeta("addToHistory", false).setMeta("preventUpdate", true));
    },
    onUpdate: ({ editor: own }) => report.changed(own),
    onFocus: () => {
      touched.current = true;
    },
    onBlur: () => report.flush(),
    onSelectionUpdate: () => setAsked(null),
  });

  const pictures = usePictures(editor, { uploadUrl, onStored: reload }, (id) => {
    const found = library.pictures?.find((each) => each.id === id);
    return { alt: found?.alt ?? "", caption: found?.caption ?? null };
  });
  handlers.current = pictures;

  const context = useEditorState({
    editor,
    selector: ({ editor: own }) => (own ? contextOf(own) : null),
  });
  const slash = useEditorState({
    editor,
    selector: ({ editor: own }) => (own ? (slashKey.getState(own.state) ?? null) : null),
  });

  const query = picking ?? slash?.query;
  const active = moved.query === query ? moved.to : 0;
  const setActive = (to: number) => setMoved({ query: query ?? "", to });
  const menu = ((): Menu | null => {
    if (!editor || query === undefined || !sheet.current) return null;
    const items = matching(query);
    if (picking === null && items.length === 0 && /\s$/.test(query)) return null;
    const box = sheet.current.getBoundingClientRect();
    const anchor =
      picking === null && slash
        ? editor.view.coordsAtPos(slash.from)
        : bar.current?.lastElementChild?.getBoundingClientRect();
    if (!anchor) return null;
    const left = Math.max(8, Math.min(anchor.left - box.left, box.width - 248));
    const spot = { top: anchor.bottom - box.top + 6, left };
    return { items, typed: picking === null, active: Math.min(active, items.length - 1), spot };
  })();

  const activeItem = menu?.items[menu.active];
  useEffect(() => {
    const text = editor?.view.dom;
    if (!text) return;
    if (menu?.typed) text.setAttribute("aria-controls", MENU_ID);
    else text.removeAttribute("aria-controls");
    if (menu?.typed && activeItem) text.setAttribute("aria-activedescendant", optionId(activeItem));
    else text.removeAttribute("aria-activedescendant");
  }, [editor, menu?.typed, activeItem]);

  const picked = picking !== null;
  useEffect(() => {
    if (picked) list.current?.focus();
  }, [picked]);

  const choose = (item: Item) => {
    if (!editor) return;
    if (menu?.typed && slash) {
      const { from } = slash;
      editor.view.dispatch(closeSlash(editor.state.tr.delete(from, editor.state.selection.from)));
    } else if (!touched.current) newLastLine(editor);
    setPicking(null);
    apply(editor, item.kind, setAsked);
  };

  const step = (key: string): boolean => {
    if (!menu) return false;
    const count = menu.items.length;
    if (key === "ArrowDown" && count) setActive((menu.active + 1) % count);
    else if (key === "ArrowUp" && count) setActive((menu.active + count - 1) % count);
    else if ((key === "Enter" || key === "Tab") && activeItem) choose(activeItem);
    else if (key === "Escape") {
      if (editor && menu.typed) editor.view.dispatch(closeSlash(editor.state.tr));
      setPicking(null);
      editor?.commands.focus();
    } else return false;
    return true;
  };
  keys.current = (event) => !event.isComposing && step(event.key);

  const listKeys = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Tab") return setPicking(null);
    if (step(event.key)) event.preventDefault();
    else if (event.key === "Backspace") setPicking((typed) => typed?.slice(0, -1) ?? null);
    else if (event.key.length === 1) {
      event.preventDefault();
      setPicking((typed) => `${typed ?? ""}${event.key}`);
    }
  };

  useEffect(() => {
    const box = titleBox.current;
    if (!box || box.value !== title) return;
    const fit = () => {
      box.style.height = "auto";
      box.style.height = `${box.scrollHeight}px`;
    };
    fit();
    let frame = 0;
    const watch = new ResizeObserver(() => {
      const width = box.clientWidth;
      if (width === 0 || width === Number(box.dataset.width)) return;
      box.dataset.width = String(width);
      frame = requestAnimationFrame(fit);
    });
    watch.observe(box);
    void document.fonts.ready.then(fit);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
    };
  }, [title]);

  return (
    <Pictures value={library.pictures}>
      <div className="ed-sheet" ref={sheet}>
        {titled ? (
          <>
            <label className="adm-hidden" htmlFor={titleId}>
              Title
            </label>
            <textarea
              id={titleId}
              className="ed-title"
              ref={titleBox}
              rows={1}
              placeholder="Title"
              value={title}
              onChange={(event) => {
                const next = event.target.value.replace(/\s*\n\s*/g, " ");
                setTitle(next);
                report.title.current = next;
                if (editor) report.changed(editor);
              }}
              onBlur={report.flush}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                editor?.commands.focus("start");
                editor?.view.focus();
              }}
            />
          </>
        ) : null}
        <Toolbar
          editor={editor}
          context={context}
          menuOpen={menu !== null}
          barRef={bar}
          onAdd={() => setPicking((open) => (open === null ? "" : null))}
        />
        {pictures.notice ? (
          <p className="ed-notice" role="status">
            {pictures.notice}
            <button type="button" className="adm-btn" onClick={() => pictures.setNotice("")}>
              OK
            </button>
          </p>
        ) : null}
        <UploadList
          uploads={pictures.uploads}
          pictures={library.pictures ?? []}
          onCancel={pictures.cancel}
          onDismiss={pictures.dismiss}
          onShow={pictures.dismiss}
        />
        <p className="adm-hidden" role="status">
          {pictures.said}
        </p>
        <EditorContent editor={editor} />
        {menu ? (
          <SlashMenu
            items={menu.items}
            active={menu.active}
            spot={menu.spot as { top: number; left: number }}
            listRef={list}
            onKey={menu.typed ? undefined : listKeys}
            onChoose={choose}
            onLeave={menu.typed ? undefined : () => setPicking(null)}
          />
        ) : null}
        {editor && context ? (
          <Dock editor={editor} context={context} asked={asked} onDone={() => setAsked(null)} />
        ) : null}
      </div>
      <PicturePicker
        open={asked === "picture"}
        onClose={() => setAsked(null)}
        listUrl={listUrl}
        uploadUrl={uploadUrl}
        onPick={(picture) => {
          setAsked(null);
          if (!editor) return;
          void reload();
          const { id: assetId, alt, caption } = picture;
          insertBlock(editor, { type: "image", attrs: { assetId, alt, caption, size: "text" } });
          editor.commands.focus();
        }}
      />
    </Pictures>
  );
}
