"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { invariant } from "../lib/invariant";
import { changeSettled } from "./liveCount";
import { follow, pageSaves, type SaveKind } from "./saveStore";

export type Problem = { readonly path: string; readonly reason: string };
export type SaveRequest<T> = { save: string; version: string | null; value: T };
export type SaveAnswer<V> =
  | { status: "saved"; version: string; value: V }
  | { status: "invalid"; problems: Problem[] }
  | { status: "not_found" }
  | { status: "conflict"; version: string }
  | { status: "unexpected"; id: string };

export type Reply<V> =
  { kind: "answer"; answer: SaveAnswer<V> } | { kind: "lost"; retry: boolean; message: string };

export type Status = "saved" | "unsaved" | "saving" | "failed" | "conflict";

export type SaveState<T> = {
  readonly value: T;
  readonly version: string | null;
  readonly revision: number;
  readonly stored: number;
  readonly pending: (SaveRequest<T> & { revision: number }) | null;
  readonly inFlight: boolean;
  readonly retries: number;
  readonly requested: boolean;
  readonly failure: { message: string; final: boolean; cause: Cause } | null;
  readonly conflict: string | null;
  readonly problems: readonly Problem[];
};

export type SaveEvent<T, V> =
  | { type: "edit"; value: T }
  | { type: "request" }
  | { type: "send"; id: string }
  | { type: "answer"; id: string; answer: SaveAnswer<V> }
  | { type: "lost"; id: string; retry: boolean; message: string }
  | { type: "overwrite" }
  | { type: "discard" };

export type Adopt<T, V> = (draft: T, stored: V) => T;

export const AUTOSAVE_PAUSE_MS = 1500;
export const RETRY_WAITS_MS: readonly number[] = [1000, 3000, 8000, 20000];
const REQUEST_TIMEOUT_MS = 30_000;
const LEAVING_MS = 2000;

export function initialState<T>(value: T, version: string | null): SaveState<T> {
  return {
    value,
    version,
    revision: 0,
    stored: 0,
    pending: null,
    inFlight: false,
    retries: 0,
    requested: false,
    failure: null,
    conflict: null,
    problems: [],
  };
}

const dirty = <T>(state: SaveState<T>): boolean => state.revision > state.stored;

type Cause = "field" | "lost" | "refused";

const failed = (cause: Cause, message: string, final = false) => ({ message, final, cause });

function answered<T, V>(
  state: SaveState<T>,
  sent: number,
  answer: SaveAnswer<V>,
  adopt: Adopt<T, V>,
): SaveState<T> {
  const settled = { ...state, pending: null, inFlight: false, retries: 0 };
  switch (answer.status) {
    case "saved":
      return {
        ...settled,
        version: answer.version,
        stored: sent,
        value: adopt(state.value, answer.value),
        requested: state.requested && state.revision > sent,
        problems: [],
      };
    case "invalid": {
      const general = answer.problems.find((problem) => problem.path === "");
      return {
        ...settled,
        problems: answer.problems,
        failure:
          state.revision > sent
            ? null
            : failed("field", general?.reason ?? "Not saved. Fix the marked fields."),
      };
    }
    case "conflict":
      return { ...settled, conflict: answer.version, requested: false };
    case "not_found":
      return { ...settled, failure: failed("refused", "Not saved. This no longer exists.", true) };
    case "unexpected":
      return {
        ...settled,
        failure: failed(
          "refused",
          `Something went wrong and this was not saved. Reference: ${answer.id}`,
        ),
      };
  }
}

export function saveStep<T, V = T>(
  state: SaveState<T>,
  event: SaveEvent<T, V>,
  adopt: Adopt<T, V> = (draft) => draft,
): SaveState<T> {
  switch (event.type) {
    case "edit": {
      const next = { ...state, value: event.value, revision: state.revision + 1 };
      if (!state.failure || state.failure.final) return next;
      return { ...next, failure: null, retries: 0 };
    }
    case "request": {
      if (state.conflict !== null || state.failure?.final || !dirty(state)) return state;
      if (state.inFlight) return { ...state, requested: true };
      return { ...state, failure: null, retries: 0, requested: true };
    }
    case "send": {
      invariant(!state.inFlight, "a save is already running");
      invariant(state.conflict === null, "a conflict must be resolved first");
      if (state.pending) return { ...state, inFlight: true };
      invariant(dirty(state), "there is nothing to save");
      const { value, version, revision } = state;
      const pending = { save: event.id, version, value, revision };
      return { ...state, pending, inFlight: true, requested: false };
    }
    case "answer": {
      if (!state.inFlight || state.pending?.save !== event.id) return state;
      return answered(state, state.pending.revision, event.answer, adopt);
    }
    case "lost": {
      if (!state.inFlight || state.pending?.save !== event.id) return state;
      const retries = state.retries + 1;
      const gaveUp = !event.retry || retries > RETRY_WAITS_MS.length;
      return {
        ...state,
        inFlight: false,
        retries,
        requested: false,
        failure: gaveUp ? failed(event.retry ? "lost" : "refused", event.message) : null,
      };
    }
    case "overwrite": {
      invariant(state.conflict !== null, "there is no conflict");
      return { ...state, version: state.conflict, conflict: null, requested: true };
    }
    case "discard":
      return initialState(state.value, state.version);
  }
}

export function nextSend<T>(state: SaveState<T>): number | null {
  if (state.conflict !== null || state.inFlight || state.failure) return null;
  if (!state.pending && !dirty(state)) return null;
  if (state.requested) return 0;
  if (state.pending && state.retries > 0) return RETRY_WAITS_MS[state.retries - 1] ?? null;
  return AUTOSAVE_PAUSE_MS;
}

export function saveStatus<T>(state: SaveState<T>): Status {
  if (state.conflict !== null) return "conflict";
  if (state.inFlight) return "saving";
  if (state.failure) return "failed";
  if (state.pending) return "saving";
  return dirty(state) ? "unsaved" : "saved";
}

export function saveKind<T>(state: SaveState<T>): SaveKind {
  const status = saveStatus(state);
  if (status === "saving") return state.retries > 0 ? "retrying" : "saving";
  if (status === "failed") return state.failure?.cause ?? "refused";
  return status;
}

export function saveMessage<T>(state: SaveState<T>): string {
  switch (saveStatus(state)) {
    case "saved":
      return "Saved";
    case "unsaved":
      return "Unsaved changes";
    case "saving":
      return state.retries > 0 ? "Connection lost. Trying again." : "Saving";
    case "failed":
      return state.failure?.message ?? "Not saved";
    case "conflict":
      return "This was changed somewhere else after you opened it. Reload to see that version, or overwrite it with yours.";
  }
}

export type SaverOptions<T, V> = {
  value: T;
  version: string | null;
  post: (request: SaveRequest<T>) => Promise<Reply<V>>;
  adopt?: Adopt<T, V>;
  newId?: () => string;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

const randomId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

export function createSaver<T, V = T>({
  value,
  version,
  post,
  adopt,
  newId = randomId,
  setTimer = (run, ms) => setTimeout(run, ms),
  clearTimer = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}: SaverOptions<T, V>) {
  invariant(version !== null || adopt !== undefined, "a new item needs adopt to learn its id");
  let state = initialState(value, version);
  let timer: unknown;
  const listeners = new Set<() => void>();

  function dispatch(event: SaveEvent<T, V>): void {
    state = saveStep(state, event, adopt);
    clearTimer(timer);
    const wait = nextSend(state);
    timer = wait === null ? undefined : setTimer(send, wait);
    for (const listener of listeners) listener();
  }

  async function send(): Promise<void> {
    dispatch({ type: "send", id: newId() });
    const { save, version, value } = state.pending as SaveRequest<T>;
    const reply = await post({ save, version, value }).catch(
      (): Reply<V> => ({ kind: "lost", retry: true, message: "Could not send the changes." }),
    );
    if (reply.kind === "answer") dispatch({ type: "answer", id: save, answer: reply.answer });
    else dispatch({ type: "lost", id: save, retry: reply.retry, message: reply.message });
  }

  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    edit: (next: T) => dispatch({ type: "edit", value: next }),
    save: () => dispatch({ type: "request" }),
    overwrite: () => dispatch({ type: "overwrite" }),
    discard: () => dispatch({ type: "discard" }),
  };
}

function isAnswer<V>(body: unknown): body is SaveAnswer<V> {
  if (typeof body !== "object" || body === null) return false;
  const { status, version, value, problems, id } = body as Record<string, unknown>;
  switch (status) {
    case "saved":
      return typeof version === "string" && value !== undefined;
    case "invalid":
      return (
        Array.isArray(problems) &&
        problems.every((p) => typeof p?.path === "string" && typeof p?.reason === "string")
      );
    case "conflict":
      return typeof version === "string";
    case "unexpected":
      return typeof id === "string";
    default:
      return status === "not_found";
  }
}

let savers = 0;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export function postSave<T, V = T>(url: string, send: Fetch = (u, init) => fetch(u, init)) {
  const post = async (request: SaveRequest<T>): Promise<Reply<V>> => {
    let response: Response;
    try {
      response = await send(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return {
        kind: "lost",
        retry: true,
        message: "Could not reach the dashboard. Check that it is running, then save again.",
      };
    }
    const body: unknown = await response.json().catch(() => null);
    if (isAnswer<V>(body)) return { kind: "answer", answer: body };
    return {
      kind: "lost",
      retry: false,
      message:
        response.status === 403
          ? "The dashboard refused this save. Open it again from its start link."
          : "The dashboard gave an answer that could not be read. Try saving again.",
    };
  };
  return (request: SaveRequest<T>): Promise<Reply<V>> => post(request).finally(changeSettled);
}

export function leavesPage(event: MouseEvent): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  const link = (event.target as Element | null)?.closest<HTMLAnchorElement>("a[href]");
  if (!link || link.hasAttribute("download")) return false;
  if (link.target !== "" && link.target !== "_self") return false;
  return !link.getAttribute("href")?.startsWith("#");
}

const agreedClicks = new WeakSet<Event>();

/**
 * Warns once when unsaved changes would be left behind. A plain link raises both a click and a
 * beforeunload, so a yes to the first also answers the second when it follows at once. Parts of
 * one page that save on their own share the answer to one click.
 */
export function leaveGuard(
  unsaved: () => boolean,
  confirm: (question: string) => boolean,
  now: () => number = Date.now,
) {
  let agreedAt = Number.NEGATIVE_INFINITY;
  return {
    beforeUnload: (event: Event) => {
      if (unsaved() && now() - agreedAt > LEAVING_MS) event.preventDefault();
    },
    click: (event: MouseEvent) => {
      if (!unsaved() || !leavesPage(event)) return;
      if (agreedClicks.has(event) || confirm("You have unsaved changes. Leave this page anyway?")) {
        agreedClicks.add(event);
        agreedAt = now();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

/**
 * The one way an admin screen saves. It autosaves after a pause, warns before the page is left
 * with unsaved changes, and reports problems by field path.
 * The url, value, version and adopt given on first render are the ones kept.
 */
export function useSave<T, V = T>({
  url,
  value,
  version,
  adopt,
}: {
  url: string;
  value: T;
  version: string | null;
  adopt?: Adopt<T, V>;
}) {
  const [saver] = useState(() =>
    createSaver<T, V>({ value, version, adopt, post: postSave<T, V>(url) }),
  );
  const state = useSyncExternalStore(saver.subscribe, saver.get, saver.get);
  const [key] = useState(() => {
    savers += 1;
    return `save-${savers}`;
  });
  const following = useRef<ReturnType<typeof follow>>(null);

  useEffect(() => {
    const { beforeUnload, click } = leaveGuard(
      () => saveStatus(saver.get()) !== "saved",
      (question) => window.confirm(question),
    );
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    const followed = follow(pageSaves, key, saver, saveKind);
    following.current = followed;
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
      saver.save();
      followed.release();
    };
  }, [saver, key]);

  const problems = new Map<string, string>();
  for (const { path, reason } of state.problems) {
    const earlier = problems.get(path);
    problems.set(path, earlier === undefined ? reason : `${earlier} ${reason}`);
  }

  return {
    value: state.value,
    version: state.version,
    status: saveStatus(state),
    message: saveMessage(state),
    problems: problems as ReadonlyMap<string, string>,
    edit: saver.edit,
    save: saver.save,
    overwrite: saver.overwrite,
    discard: saver.discard,
    forget: () => following.current?.forget(),
    reload: () => {
      saver.discard();
      window.location.reload();
    },
  };
}
