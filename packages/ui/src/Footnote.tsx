"use client";

import { useEffect, useRef, useState } from "react";
import { type CompareOutputView, OutputCompare } from "./OutputCompare";

export type SourceNoteView = {
  id: string;
  number: number;
  kind: "source";
  label: string;
  path: string;
  lines?: string;
  shortSha: string;
  pinHref: string;
  commitHref: string;
  excerpt?: string;
};

export type CompareNoteView = {
  id: string;
  number: number;
  kind: "compare";
  title: string;
  explanation: string;
  outputs: readonly [CompareOutputView, CompareOutputView];
};

export type NoteView = SourceNoteView | CompareNoteView;

export type FootnoteLayerProps = { notes: readonly NoteView[]; rootId: string };

type OpenNote = { id: string; number: string; fallback: HTMLElement };

const NOTE_PREFIX = "user-content-fn-";
const BACK_PREFIX = "user-content-fnref-";
const HASH_PREFIX = "#note-";
const MARGIN_QUERY = "(min-width: 1200px)";
const BLOCKS = "p, li, blockquote, h2, h3, h4, td";

function NoteBody({ note }: { note: NoteView }) {
  if (note.kind === "compare") {
    return (
      <OutputCompare title={note.title} explanation={note.explanation} outputs={note.outputs} />
    );
  }
  return (
    <div className="fn-source">
      <p className="fn-source-label">{note.label}</p>
      <p className="fn-source-where">
        <code>{note.path}</code>
        {note.lines ? <span> lines {note.lines}</span> : null}
        <span>
          {" "}
          at commit <code>{note.shortSha}</code>
        </span>
      </p>
      {note.excerpt ? <pre className="fn-excerpt">{note.excerpt}</pre> : null}
      <p className="fn-source-links">
        <a href={note.pinHref}>Open these lines on GitHub</a>
        <a href={note.commitHref}>Open the commit</a>
      </p>
    </div>
  );
}

function noteFromHash(): string | undefined {
  const hash = decodeURIComponent(window.location.hash);
  return hash.startsWith(HASH_PREFIX) ? hash.slice(HASH_PREFIX.length) : undefined;
}

/**
 * Typed footnote blocks and the script that opens them. Without script every
 * block is listed after the essay with a return link, next to the ordinary
 * footnotes. With script a reference opens its note beside the paragraph, in
 * the margin when it is free and inline when it is not. Escape, the close
 * button and the browser's back button all close it and return to the text.
 */
export function FootnoteLayer({ notes, rootId }: FootnoteLayerProps) {
  const [open, setOpen] = useState<OpenNote | null>(null);
  const panel = useRef<HTMLElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const fallbackSlot = useRef<HTMLDivElement>(null);
  const closeNote = useRef<() => void>(() => {});

  useEffect(() => {
    const root = document.getElementById(rootId);
    const host = slot.current;
    const home = host?.parentElement;
    if (root === null || !host || !home) return;
    root.dataset.notes = "enhanced";
    let current: OpenNote | null = null;

    const refOf = (id: string) =>
      Array.from(root.querySelectorAll<HTMLAnchorElement>("a[data-footnote-ref]")).find(
        (anchor) => anchor.getAttribute("href") === `#${NOTE_PREFIX}${id}`,
      );

    const hide = (focus: boolean) => {
      if (current === null) return;
      const ref = refOf(current.id);
      home.append(host);
      host.className = "fn-slot";
      ref?.setAttribute("aria-expanded", "false");
      ref?.removeAttribute("aria-controls");
      current = null;
      setOpen(null);
      if (focus) ref?.focus();
    };

    const show = (id: string, push: boolean) => {
      const ref = refOf(id);
      const item = document.getElementById(`${NOTE_PREFIX}${id}`);
      if (ref === undefined || item === null) return;
      hide(false);
      const block = ref.closest(BLOCKS) ?? ref.parentElement ?? root;
      const free = root.dataset.focus === "essay" || root.querySelector(".session-aside") === null;
      const margin = window.matchMedia(MARGIN_QUERY).matches && free;
      host.className = margin ? "fn-slot fn-margin" : "fn-slot fn-inline";
      if (margin) block.before(host);
      else block.after(host);
      const copy = item.cloneNode(true) as HTMLElement;
      for (const back of copy.querySelectorAll("[data-footnote-backref]")) back.remove();
      current = { id, number: ref.textContent ?? "", fallback: copy };
      ref.setAttribute("aria-expanded", "true");
      ref.setAttribute("aria-controls", "note-panel");
      if (push) window.history.pushState({ note: id }, "", `${HASH_PREFIX}${id}`);
      setOpen(current);
    };

    const close = () => {
      if (current === null) return;
      if (window.history.state?.note === current.id) window.history.back();
      else hide(true);
    };

    closeNote.current = close;

    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as Element).closest?.("a[data-footnote-ref]");
      if (!anchor || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const id = anchor.getAttribute("href")?.slice(`#${NOTE_PREFIX}`.length);
      if (!id) return;
      event.preventDefault();
      if (current?.id === id) close();
      else show(id, true);
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
      if (event.key !== " ") return;
      const anchor = (event.target as Element).closest?.("a[data-footnote-ref]");
      if (anchor) {
        event.preventDefault();
        (anchor as HTMLElement).click();
      }
    };

    const onPop = () => {
      const id = noteFromHash();
      if (id === undefined) hide(true);
      else if (current?.id !== id) show(id, false);
    };

    root.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    window.addEventListener("popstate", onPop);
    window.addEventListener("hashchange", onPop);
    const initial = noteFromHash();
    if (initial !== undefined) show(initial, false);
    return () => {
      root.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("hashchange", onPop);
      home.append(host);
      delete root.dataset.notes;
    };
  }, [rootId]);

  useEffect(() => {
    if (open === null) return;
    fallbackSlot.current?.replaceChildren(...open.fallback.childNodes);
    panel.current?.focus();
  }, [open]);

  const note = open === null ? undefined : notes.find((item) => item.id === open.id);
  return (
    <>
      {notes.length > 0 ? (
        <section className="fn-blocks" aria-labelledby="fn-blocks-heading">
          <h2 id="fn-blocks-heading">Notes in detail</h2>
          {notes.map((item) => (
            <div className="fn-block" id={`note-${item.id}`} key={item.id}>
              <p className="fn-block-head">Note {item.number}</p>
              <NoteBody note={item} />
              <p>
                <a href={`#${BACK_PREFIX}${item.id}`}>Back to the text</a>
              </p>
            </div>
          ))}
        </section>
      ) : null}
      <div className="fn-slot" ref={slot}>
        {open === null ? null : (
          <section
            id="note-panel"
            className="fn-panel"
            aria-label={`Note ${open.number}`}
            tabIndex={-1}
            ref={panel}
          >
            {note ? <NoteBody note={note} /> : null}
            <div className="fn-fallback" ref={fallbackSlot} />
            <div className="fn-actions">
              <a
                className="fn-return"
                href={`#${BACK_PREFIX}${open.id}`}
                onClick={(event) => {
                  event.preventDefault();
                  closeNote.current();
                }}
              >
                Back to the text
              </a>
              <button type="button" className="icon-button" onClick={() => closeNote.current()}>
                Close note
              </button>
            </div>
          </section>
        )}
      </div>
    </>
  );
}
