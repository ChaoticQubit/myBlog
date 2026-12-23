"use client";

import PageLink from "next/link";
import {
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { invariant } from "./lib/invariant";

export type Citation = { id: string; label: string; url: string };
export type Link = { label: string; url: string };
export type Turn =
  | { role: "visitor"; text: string }
  | { role: "assistant"; kind: "answer"; text: string; citations: Citation[] }
  | { role: "assistant"; kind: "abstain"; text: string; links: Link[] };
export type Failure = "unavailable" | "rate_limited" | "timeout" | "rejected" | "network";
export type Phase =
  | { name: "ready" }
  | { name: "pending"; question: string }
  | { name: "stopped"; question: string }
  | { name: "failed"; failure: Failure; question: string; retryAfter?: number };
export type State = { turns: Turn[]; phase: Phase };
export type Action =
  | { type: "send"; question: string }
  | { type: "retry" }
  | { type: "answered"; turn: Turn }
  | { type: "failed"; failure: Failure; retryAfter?: number }
  | { type: "stopped" }
  | { type: "clear" };
export type Outcome =
  { ok: true; turn: Turn } | { ok: false; failure: Failure; retryAfter?: number };

const MAX_QUESTION = 2000;
const MAX_TURNS = 6;
const DEFAULT_WAIT = 300;
const MAX_WAIT = 3600;
const ESSAY = /^\/writing\/([a-z0-9][a-z0-9-]{0,99})\/?$/;

export const initial: State = { turns: [], phase: { name: "ready" } };

/** The essay slug when the path is an essay page, else null. */
export function pageSlug(pathname: string): string | null {
  return ESSAY.exec(pathname)?.[1] ?? null;
}

/** A path on this site, or null for anything that could leave it. */
export function safeHref(url: string): string | null {
  return url.startsWith("/") && !url.startsWith("//") && !url.includes("\\") ? url : null;
}

/** "5 minutes" or "30 seconds", rounded up to whole minutes from a minute on. */
export function waitText(seconds: number): string {
  if (seconds < 60) return seconds === 1 ? "1 second" : `${seconds} seconds`;
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/**
 * The JSON body for /api/chat: exactly question, history and page. History is the last six prior
 * turns, each cut to the route's limit, so the route never rejects it for size.
 */
export function buildRequest(prior: readonly Turn[], question: string, page: string | null) {
  const history = prior.slice(-MAX_TURNS).map((turn) => ({
    role: turn.role,
    text: turn.text.slice(0, MAX_QUESTION),
  }));
  return { question, history, page };
}

function isCitations(value: unknown): value is Citation[] {
  return (
    Array.isArray(value) &&
    value.every(
      (c) =>
        typeof c === "object" &&
        c !== null &&
        typeof c.id === "string" &&
        typeof c.label === "string" &&
        typeof c.url === "string",
    )
  );
}

function isLinks(value: unknown): value is Link[] {
  return (
    Array.isArray(value) &&
    value.every(
      (l) =>
        typeof l === "object" &&
        l !== null &&
        typeof l.label === "string" &&
        typeof l.url === "string",
    )
  );
}

/** Turns one /api/chat response into a conversation turn or a named failure. */
export function readResponse(status: number, retryAfter: string | null, body: unknown): Outcome {
  if (status === 200) {
    const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    if (typeof b.text === "string" && b.text !== "") {
      if (b.kind === "answer" && isCitations(b.citations)) {
        return {
          ok: true,
          turn: { role: "assistant", kind: "answer", text: b.text, citations: b.citations },
        };
      }
      if (b.kind === "abstain" && isLinks(b.links)) {
        return {
          ok: true,
          turn: { role: "assistant", kind: "abstain", text: b.text, links: b.links },
        };
      }
    }
    return { ok: false, failure: "network" };
  }
  if (status === 429) {
    const seconds = Number.parseInt(retryAfter ?? "", 10);
    const wait = Number.isNaN(seconds) ? DEFAULT_WAIT : Math.min(Math.max(seconds, 1), MAX_WAIT);
    return { ok: false, failure: "rate_limited", retryAfter: wait };
  }
  if (status === 504) return { ok: false, failure: "timeout" };
  if (status === 400 || status === 403) return { ok: false, failure: "rejected" };
  return { ok: false, failure: "unavailable" };
}

/** The conversation as a state machine; an event that does not fit the phase changes nothing. */
export function reduce(state: State, action: Action): State {
  const { phase } = state;
  switch (action.type) {
    case "send":
      return {
        turns: [...state.turns, { role: "visitor", text: action.question }],
        phase: { name: "pending", question: action.question },
      };
    case "retry":
      return phase.name === "failed" || phase.name === "stopped"
        ? { ...state, phase: { name: "pending", question: phase.question } }
        : state;
    case "answered":
      return phase.name === "pending"
        ? { turns: [...state.turns, action.turn], phase: { name: "ready" } }
        : state;
    case "failed":
      if (phase.name !== "pending") return state;
      return {
        ...state,
        phase: {
          name: "failed",
          failure: action.failure,
          question: phase.question,
          ...(action.retryAfter === undefined ? {} : { retryAfter: action.retryAfter }),
        },
      };
    case "stopped":
      return phase.name === "pending"
        ? { ...state, phase: { name: "stopped", question: phase.question } }
        : state;
    case "clear":
      return initial;
  }
}

const keys = new WeakMap<Turn, number>();
let nextKey = 0;

/** A stable list key for a turn, since turns have no id and are never reordered. */
function keyOf(turn: Turn): number {
  const known = keys.get(turn);
  if (known !== undefined) return known;
  nextKey += 1;
  keys.set(turn, nextKey);
  return nextKey;
}

let held: AbortController | null = null;

/** Takes this tab's single request slot, or null when a request is already running. */
export function acquire(): AbortController | null {
  if (held !== null) return null;
  held = new AbortController();
  return held;
}

/** Frees the slot; only the request that holds it may. */
export function release(controller: AbortController): void {
  invariant(held === controller, "a request releases the request it holds");
  held = null;
}

const STARTERS = [
  "What is Arman working on?",
  "Which essay should I read first?",
  "Has Arman changed his mind about anything?",
];
const PAGE_STARTERS = ["What is this essay about?", "Has Arman changed his mind about this?"];

const FAILURE_TEXT: Record<Exclude<Failure, "rate_limited">, string> = {
  unavailable: "The AI guide is not available right now.",
  timeout: "The answer took too long.",
  rejected: "That question could not be sent. Change it and try again.",
  network: "The answer did not arrive. Check your connection.",
};

const FILLS_THE_SCREEN = "(max-width: 640px)";

function Links({ links }: { links: readonly Link[] }) {
  const safe = links.flatMap((l) => {
    const href = safeHref(l.url);
    return href === null ? [] : [{ label: l.label, href }];
  });
  if (safe.length === 0) return null;
  return (
    <ul className="persona-sources">
      {safe.map((l) => (
        <li key={`${l.href} ${l.label}`}>
          <PageLink href={l.href}>{l.label}</PageLink>
        </li>
      ))}
    </ul>
  );
}

function TurnView({ turn }: { turn: Turn }) {
  if (turn.role === "visitor") {
    return (
      <li className="persona-turn persona-visitor">
        <span className="sr-only">You: </span>
        {turn.text}
      </li>
    );
  }
  const links =
    turn.kind === "answer"
      ? turn.citations.map((c) => ({ label: c.label, url: c.url }))
      : turn.links;
  return (
    <li className="persona-turn persona-assistant">
      <span className="sr-only">AI guide: </span>
      <p>{turn.text}</p>
      {links.length > 0 && (
        <>
          <p className="persona-sources-label">{turn.kind === "answer" ? "Sources" : "Next"}</p>
          <Links links={links} />
        </>
      )}
    </li>
  );
}

function statusText(state: State, unavailable: boolean): string {
  const { phase } = state;
  if (unavailable) return "The AI guide is not available.";
  if (phase.name === "pending") return "Waiting for an answer.";
  if (phase.name === "stopped") return "Stopped.";
  if (phase.name === "ready" && state.turns.length > 0) return "Answer ready.";
  return "";
}

/** The pages this site has that the panel may point a visitor to. */
export type PersonaPages = {
  contact: boolean;
  search: boolean;
  writing: boolean;
};

type PanelProps = PersonaPages & {
  open: boolean;
  /** The first line of the chat, from the site settings. */
  opener: string;
  onClose: () => void;
  pathname: string;
  unavailable: boolean;
  onUnavailable: () => void;
};

/**
 * The nonmodal chat panel. It holds the conversation in memory only: nothing is stored, a request
 * is aborted on Stop, Clear, Close and unmount, and a failed or stopped question is resent only
 * when the visitor presses Retry.
 */
export function PersonaPanel({
  open,
  opener,
  onClose,
  pathname,
  unavailable,
  onUnavailable,
  contact,
  search,
  writing,
}: PanelProps) {
  const [state, dispatch] = useReducer(reduce, initial);
  const [draft, setDraft] = useState("");
  const [withPage, setWithPage] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const live = useRef<AbortController | null>(null);
  const stopping = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const slug = pageSlug(pathname);
  const page = withPage ? slug : null;
  const { phase } = state;
  const pending = phase.name === "pending";

  useEffect(() => {
    if (open) heading.current?.focus();
  }, [open]);

  useEffect(() => {
    const rateLimited = phase.name === "failed" && phase.failure === "rate_limited";
    if (!rateLimited) return;
    setBlocked(true);
    const timer = setTimeout(() => setBlocked(false), (phase.retryAfter ?? DEFAULT_WAIT) * 1000);
    return () => clearTimeout(timer);
  }, [phase]);

  useEffect(
    () => () => {
      stopping.current = false;
      live.current?.abort();
    },
    [],
  );

  async function run(question: string, prior: readonly Turn[]) {
    const controller = acquire();
    if (controller === null) return;
    live.current = controller;
    stopping.current = false;
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildRequest(prior, question, page)),
        signal: controller.signal,
        cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      if (controller.signal.aborted) throw new DOMException("aborted", "AbortError");
      const outcome = readResponse(response.status, response.headers.get("retry-after"), body);
      if (outcome.ok) {
        dispatch({ type: "answered", turn: outcome.turn });
        return;
      }
      if (outcome.failure === "unavailable") onUnavailable();
      dispatch({
        type: "failed",
        failure: outcome.failure,
        ...(outcome.retryAfter === undefined ? {} : { retryAfter: outcome.retryAfter }),
      });
    } catch {
      if (controller.signal.aborted) {
        if (stopping.current) dispatch({ type: "stopped" });
      } else {
        dispatch({ type: "failed", failure: "network" });
      }
    } finally {
      release(controller);
      live.current = null;
    }
  }

  function stop() {
    stopping.current = true;
    live.current?.abort();
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const question = draft.trim();
    if (question === "" || pending || unavailable || blocked || live.current !== null) return;
    const prior = state.turns;
    setDraft("");
    dispatch({ type: "send", question });
    void run(question, prior);
  }

  function retry() {
    if (phase.name !== "failed" && phase.name !== "stopped") return;
    if (blocked || unavailable || live.current !== null) return;
    dispatch({ type: "retry" });
    void run(phase.question, state.turns.slice(0, -1));
  }

  function clear() {
    stopping.current = false;
    live.current?.abort();
    dispatch({ type: "clear" });
    setDraft("");
    heading.current?.focus();
  }

  function close() {
    stop();
    onClose();
  }

  function onClick(event: MouseEvent) {
    const followed = event.defaultPrevented && (event.target as Element).closest("a") !== null;
    if (followed && window.matchMedia(FILLS_THE_SCREEN).matches) onClose();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
    }
  }

  function onFieldKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) submit();
  }

  function startWith(text: string) {
    setDraft(text);
    field.current?.focus();
  }

  const starters = (page === null ? STARTERS : [...PAGE_STARTERS, ...STARTERS.slice(0, 1)]).filter(
    (starter) => writing || !starter.includes("essay"),
  );
  const failed = phase.name === "failed" ? phase : null;
  const status = statusText(state, unavailable);

  return (
    <aside
      id="persona-panel"
      className="persona-panel"
      aria-labelledby="persona-title"
      hidden={!open}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      <div className="persona-head">
        <h2 id="persona-title" tabIndex={-1} ref={heading}>
          Ask Arman · AI
        </h2>
        <button type="button" className="persona-button" onClick={close}>
          Close
        </button>
      </div>

      <div className="persona-body">
        <p className="persona-intro">{opener}</p>
        <p className="persona-intro">
          I'm an AI guide to Arman's work, built from {writing ? "his published writing and " : ""}
          notes he has approved for answers. I can make mistakes.
          {contact && (
            <>
              {" "}
              If you want to reach Arman personally, use{" "}
              <PageLink href="/contact">Contact</PageLink>.
            </>
          )}
        </p>
        {state.turns.length === 0 && (
          <div className="persona-disclosure">
            <h3>Before you send</h3>
            <p>
              Your question, and up to the last six turns of this conversation, go to Anthropic's
              Claude service together with passages from approved content. How long that service
              keeps requests is set by its own terms. This site keeps no copy of the conversation:
              Clear, or closing the tab, removes it. To limit use, the site counts requests per hour
              against a one-way hash of your network address and deletes the counts after two days.
              Please leave out sensitive details. Nothing is sent until you press Send. See{" "}
              <PageLink href="/privacy">Privacy</PageLink>.
            </p>
          </div>
        )}

        <div role="log" aria-label="Conversation">
          <ol className="persona-log">
            {state.turns.map((turn) => (
              <TurnView key={keyOf(turn)} turn={turn} />
            ))}
          </ol>
        </div>

        <p className="persona-status" role="status">
          {status}
        </p>

        {unavailable && (
          <p className="persona-notice">
            The AI guide is off or out of reach.
            {search && (
              <>
                {" "}
                You can still <PageLink href="/search">search</PageLink> the site.
              </>
            )}
            {contact && (
              <>
                {" "}
                To reach Arman, use <PageLink href="/contact">Contact</PageLink>.
              </>
            )}
          </p>
        )}

        {failed !== null && !unavailable && (
          <div className="persona-notice">
            <p>
              {failed.failure === "rate_limited"
                ? `Too many questions for now. Try again in about ${waitText(failed.retryAfter ?? DEFAULT_WAIT)}.`
                : FAILURE_TEXT[failed.failure]}
            </p>
            {failed.failure !== "rejected" && (
              <button type="button" className="persona-button" onClick={retry} disabled={blocked}>
                Retry
              </button>
            )}
          </div>
        )}

        {phase.name === "stopped" && (
          <div className="persona-notice">
            <p>Stopped. Nothing more will be sent unless you press Retry.</p>
            <button type="button" className="persona-button" onClick={retry}>
              Retry
            </button>
          </div>
        )}

        {slug !== null && withPage && !unavailable && (
          <p className="persona-context">
            <span>This essay is part of the question.</span>
            <button type="button" className="persona-link" onClick={() => setWithPage(false)}>
              Remove this page
            </button>
          </p>
        )}

        {!unavailable && state.turns.length === 0 && (
          <ul className="persona-starters" aria-label="Starter questions">
            {starters.map((text) => (
              <li key={text}>
                <button type="button" className="persona-link" onClick={() => startWith(text)}>
                  {text}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {!unavailable && (
        <form className="persona-form" onSubmit={submit}>
          <label htmlFor="persona-question">Your question</label>
          <textarea
            id="persona-question"
            ref={field}
            rows={3}
            maxLength={MAX_QUESTION}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onFieldKey}
          />
          <div className="persona-actions">
            <button
              type="submit"
              className="persona-button persona-primary"
              disabled={draft.trim() === "" || pending || blocked}
            >
              Send
            </button>
            {pending && (
              <button type="button" className="persona-button" onClick={stop}>
                Stop
              </button>
            )}
          </div>
        </form>
      )}

      <div className="persona-foot">
        <button type="button" className="persona-link" onClick={clear}>
          Clear conversation
        </button>
        {contact && <PageLink href="/contact">Contact</PageLink>}
      </div>
    </aside>
  );
}
