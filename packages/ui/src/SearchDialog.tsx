"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
} from "react";
import { invariant } from "./lib/invariant";

const MAX_QUERY_CHARS = 200;
const DEBOUNCE_MS = 250;
const KINDS = ["essay", "project", "unfinished", "resume", "page", "shelf"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const KIND_LABEL: Record<Kind, string> = {
  essay: "Essay",
  project: "Project",
  unfinished: "Unfinished",
  resume: "R\u00e9sum\u00e9",
  page: "Page",
  shelf: "Shelf",
};

type Kind = (typeof KINDS)[number];
type Mode = "hybrid" | "keyword";

export type Hit = {
  readonly kind: Kind;
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly date: string | null;
};

export type Body = {
  readonly mode: Mode;
  readonly results: readonly Hit[];
  readonly next: string | null;
};

export type SearchState = {
  readonly phase: "idle" | "loading" | "ready" | "error";
  readonly query: string;
  readonly hits: readonly Hit[];
  readonly next: string | null;
  readonly mode: Mode;
  readonly loadingMore: boolean;
  readonly moreFailed: boolean;
};

export type SearchAction =
  | { readonly type: "clear" }
  | { readonly type: "start"; readonly query: string }
  | { readonly type: "more" }
  | {
      readonly type: "loaded";
      readonly query: string;
      readonly append: boolean;
      readonly body: Body;
    }
  | { readonly type: "failed"; readonly query: string; readonly append: boolean };

export const initialSearch: SearchState = {
  phase: "idle",
  query: "",
  hits: [],
  next: null,
  mode: "hybrid",
  loadingMore: false,
  moreFailed: false,
};

/**
 * Builds the request path for one page of results. The caller passes a query that is already
 * trimmed and within the length the API accepts, so anything else is a bug and throws.
 */
export function searchUrl(query: string, cursor: string | null = null): string {
  invariant(
    query !== "" && query === query.trim() && query.length <= MAX_QUERY_CHARS,
    "a search query is trimmed, not empty and at most 200 characters",
  );
  invariant(cursor === null || /^\d+$/.test(cursor), "a cursor is a whole number");
  const base = `/api/search?q=${encodeURIComponent(query)}`;
  return cursor === null ? base : `${base}&cursor=${cursor}`;
}

function isHit(value: unknown): value is Hit {
  if (typeof value !== "object" || value === null) return false;
  const hit = value as Record<string, unknown>;
  return (
    (KINDS as readonly unknown[]).includes(hit.kind) &&
    typeof hit.title === "string" &&
    typeof hit.snippet === "string" &&
    typeof hit.url === "string" &&
    /^\/(?![/\\])/.test(hit.url) &&
    (hit.date === null || typeof hit.date === "string")
  );
}

/**
 * Checks the body of /api/search at the edge of the page. Anything that does not have the
 * exact shape, including a link that leaves the site, is refused and shown as an error.
 */
export function parseBody(value: unknown): Body | null {
  if (typeof value !== "object" || value === null) return null;
  const body = value as Record<string, unknown>;
  if (body.mode !== "hybrid" && body.mode !== "keyword") return null;
  if (!Array.isArray(body.results) || !body.results.every(isHit)) return null;
  if (body.next !== null && typeof body.next !== "string") return null;
  return { mode: body.mode, results: body.results, next: body.next };
}

/**
 * The search view as a state machine. An answer for a query that is no longer the current one
 * is dropped, and more results can only follow results that are shown with a cursor.
 */
export function searchReducer(state: SearchState, action: SearchAction): SearchState {
  switch (action.type) {
    case "clear":
      return initialSearch;
    case "start":
      return { ...initialSearch, phase: "loading", query: action.query };
    case "more":
      invariant(state.phase === "ready" && state.next !== null, "more needs a shown next page");
      return { ...state, loadingMore: true, moreFailed: false };
    case "loaded": {
      if (action.query !== state.query) return state;
      invariant(!action.append || state.phase === "ready", "results are appended to shown results");
      return {
        phase: "ready",
        query: state.query,
        hits: action.append ? [...state.hits, ...action.body.results] : action.body.results,
        next: action.body.next,
        mode: action.body.mode,
        loadingMore: false,
        moreFailed: false,
      };
    }
    case "failed":
      if (action.query !== state.query) return state;
      if (action.append) return { ...state, loadingMore: false, moreFailed: true };
      return { ...initialSearch, phase: "error", query: state.query };
  }
}

/**
 * Where arrow keys move focus: -1 is the field and 0 to count-1 are the results. Down goes
 * toward the last result and up toward the field, and both stop at the ends.
 */
export function stepIndex(current: number, count: number, key: "ArrowDown" | "ArrowUp"): number {
  invariant(count >= 0, "the result count is not negative");
  invariant(current >= -1 && current < Math.max(count, 1), "the focus index is in the list");
  if (key === "ArrowUp") return Math.max(-1, current - 1);
  return Math.min(count - 1, current + 1);
}

/** Writes "2026-03-04" as "4 Mar 2026", and gives null for anything that is not a real day. */
export function formatDay(value: string | null): string | null {
  const match = value === null ? null : /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  const real =
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day;
  return real ? `${day} ${MONTHS[month - 1]} ${year}` : null;
}

function linksOf(list: HTMLOListElement | null): HTMLAnchorElement[] {
  return [...(list?.querySelectorAll<HTMLAnchorElement>("a.search-hit-link") ?? [])];
}

function normalize(text: string): string {
  return text.replace(/\s+/gu, " ").trim().slice(0, MAX_QUERY_CHARS).trim();
}

async function fetchPage(
  query: string,
  cursor: string | null,
  signal: AbortSignal,
): Promise<Body | null> {
  try {
    const response = await fetch(searchUrl(query, cursor), {
      signal,
      headers: { accept: "application/json" },
    });
    return response.ok ? parseBody(await response.json()) : null;
  } catch {
    return null;
  }
}

function statusText(state: SearchState): string {
  if (state.phase === "idle") return "Type to search the site.";
  if (state.phase === "loading") return "Searching.";
  if (state.phase === "error") {
    return "Search is unavailable right now. The pages themselves still work, so try again in a moment.";
  }
  if (state.moreFailed) return "More results could not be loaded.";
  if (state.loadingMore) return "Loading more results.";
  if (state.hits.length === 0)
    return `Nothing matched \u201c${state.query}\u201d. Try other words, or browse from the menu.`;
  return `Results for \u201c${state.query}\u201d.`;
}

type PanelProps = {
  readonly variant: "dialog" | "page";
  readonly inputRef?: RefObject<HTMLInputElement | null>;
  readonly onDone?: () => void;
};

/**
 * The search field with its results, shared by the dialog and the /search page. Typing
 * searches after a short pause, Enter follows the first result, and the arrow keys walk the
 * results. States are written in one polite status region, and no total is ever shown.
 */
export function SearchPanel({ variant, inputRef, onDone }: PanelProps) {
  const router = useRouter();
  const ownRef = useRef<HTMLInputElement | null>(null);
  const field = inputRef ?? ownRef;
  const list = useRef<HTMLOListElement | null>(null);
  const abort = useRef<AbortController | null>(null);
  const ranTries = useRef(0);
  const focusFrom = useRef<number | null>(null);
  const id = useId();
  const [text, setText] = useState("");
  const [tries, setTries] = useState(0);
  const [state, dispatch] = useReducer(searchReducer, initialSearch);
  const query = normalize(text);
  const page = variant === "page";

  useEffect(() => {
    if (!page) return;
    setText(new URLSearchParams(window.location.search).get("q") ?? "");
  }, [page]);

  useEffect(() => {
    if (page) {
      window.history.replaceState(null, "", query === "" ? "/search" : searchPath(query));
    }
  }, [page, query]);

  useEffect(() => {
    abort.current?.abort();
    if (query === "") {
      dispatch({ type: "clear" });
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    const wait = tries === ranTries.current ? DEBOUNCE_MS : 0;
    ranTries.current = tries;
    const timer = setTimeout(() => {
      dispatch({ type: "start", query });
      void fetchPage(query, null, controller.signal).then((body) => {
        if (controller.signal.aborted) return;
        if (body === null) dispatch({ type: "failed", query, append: false });
        else dispatch({ type: "loaded", query, append: false, body });
      });
    }, wait);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, tries]);

  useEffect(() => {
    const from = focusFrom.current;
    if (from === null || state.hits.length <= from) return;
    focusFrom.current = null;
    linksOf(list.current)[from]?.focus();
  }, [state.hits]);

  function searchNow() {
    setTries((n) => n + 1);
  }

  function submit() {
    const first = state.hits[0];
    if (state.phase === "ready" && state.query === query && first !== undefined) {
      router.push(first.url);
      onDone?.();
      return;
    }
    if (query !== "") searchNow();
  }

  function more() {
    invariant(state.next !== null, "the more button needs a next page");
    const cursor = state.next;
    const asked = state.query;
    focusFrom.current = state.hits.length;
    dispatch({ type: "more" });
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    void fetchPage(asked, cursor, controller.signal).then((body) => {
      if (controller.signal.aborted) return;
      if (body === null) dispatch({ type: "failed", query: asked, append: true });
      else dispatch({ type: "loaded", query: asked, append: true, body });
    });
  }

  function onFieldKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape" && !page) {
      event.preventDefault();
      onDone?.();
      return;
    }
    if (event.key !== "ArrowDown" || linksOf(list.current).length === 0) return;
    event.preventDefault();
    linksOf(list.current)[stepIndex(-1, linksOf(list.current).length, "ArrowDown")]?.focus();
  }

  function onListKey(event: KeyboardEvent<HTMLOListElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const all = linksOf(list.current);
    const current = all.indexOf(document.activeElement as HTMLAnchorElement);
    if (current < 0) return;
    event.preventDefault();
    const next = stepIndex(current, all.length, event.key);
    if (next < 0) field.current?.focus();
    else all[next]?.focus();
  }

  const shown = state.phase === "ready";
  return (
    <div className={`search-panel search-panel-${variant}`}>
      <form
        className="search-form"
        {...(page ? { role: "search", "aria-label": "Site search", action: "/search" } : {})}
        method="get"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <label htmlFor={`${id}-q`} className={page ? "search-label" : "sr-only"}>
          Search the site
        </label>
        <input
          ref={field}
          id={`${id}-q`}
          name="q"
          type="search"
          className="search-input"
          value={text}
          maxLength={MAX_QUERY_CHARS}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onFieldKey}
        />
      </form>
      <div className="search-status" role="status" aria-live="polite">
        <p className="search-state">{statusText(state)}</p>
        {shown && state.mode === "keyword" ? (
          <p className="search-note">
            Matching by meaning is off for now, so only the words you typed are matched.
          </p>
        ) : null}
      </div>
      {state.phase === "error" ? (
        <button type="button" className="search-button" onClick={searchNow}>
          Try again
        </button>
      ) : null}
      {shown && state.hits.length > 0 ? (
        <ol className="search-hits" ref={list} onKeyDown={onListKey}>
          {state.hits.map((hit) => {
            const day = formatDay(hit.date);
            return (
              <li key={`${hit.url} ${hit.title} ${hit.snippet}`} className="search-hit">
                <Link className="search-hit-link" href={hit.url} onClick={onDone}>
                  {hit.title}
                </Link>
                <p className="search-meta">
                  <span>{KIND_LABEL[hit.kind]}</span>
                  {day === null || hit.date === null ? null : (
                    <>
                      <span aria-hidden="true">{" \u00b7 "}</span>
                      <time dateTime={hit.date}>{day}</time>
                    </>
                  )}
                </p>
                <p className="search-snippet">{hit.snippet}</p>
              </li>
            );
          })}
        </ol>
      ) : null}
      {shown && state.next !== null ? (
        <button type="button" className="search-button" disabled={state.loadingMore} onClick={more}>
          Show more
        </button>
      ) : null}
      {!page && query !== "" ? (
        <p className="search-all">
          <Link href={searchPath(query)} onClick={onDone}>
            Open the search page
          </Link>
        </p>
      ) : null}
    </div>
  );
}

function searchPath(query: string): string {
  return `/search?q=${encodeURIComponent(query)}`;
}

/**
 * The header's Search button and the dialog it opens. Ctrl or Cmd with K opens it too, and
 * nothing else on the keyboard is taken. The native dialog traps focus, closes on Escape and
 * on a change of page, keeping what was typed, and focus goes back to where it was.
 */
export function SearchDialog() {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const field = useRef<HTMLInputElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const pathname = usePathname();

  const open = useCallback(() => {
    const element = dialog.current;
    invariant(element !== null, "the search dialog is mounted before it opens");
    if (element.open) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    field.current?.focus();
    field.current?.select();
  }, []);

  const close = useCallback(() => dialog.current?.close(), []);
  const shownAt = useRef(pathname);

  useEffect(() => {
    if (shownAt.current === pathname) return;
    shownAt.current = pathname;
    close();
  }, [pathname, close]);

  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      const chord = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
      if (!chord || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      open();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  function restoreFocus() {
    const back = opener.current?.isConnected ? opener.current : trigger.current;
    opener.current = null;
    back?.focus();
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="icon-button"
        aria-keyshortcuts="Control+K Meta+K"
        aria-haspopup="dialog"
        onClick={open}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <span>Search</span>
      </button>
      <dialog
        ref={dialog}
        className="search-dialog"
        aria-labelledby={titleId}
        onClose={restoreFocus}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        <div className="search-dialog-body">
          <div className="search-dialog-head">
            <h2 id={titleId} className="search-dialog-title">
              Search
            </h2>
            <button type="button" className="search-button" onClick={close}>
              Close
            </button>
          </div>
          <SearchPanel variant="dialog" inputRef={field} onDone={close} />
        </div>
      </dialog>
    </>
  );
}
