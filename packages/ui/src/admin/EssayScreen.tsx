"use client";

import type { JSONContent } from "@tiptap/core";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type Essay, EssayEditor } from "./editor/EssayEditor";
import { Button, Segmented, Sheet, Tag, TextArea, TextField } from "./parts";
import { SaveTrouble } from "./SaveState";
import type { ShelfItem } from "./ShelfScreen";
import { pageSaves } from "./saveStore";
import { leaveGuard, postSave, useSave } from "./useSave";
import { statusTags } from "./WritingScreen";

export type EssayState = "draft" | "ready" | "withdrawn";
export type Standing = ShelfItem["state"];

export type EssayData = {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly content: JSONContent;
  readonly date: string;
  readonly tags: string;
  readonly summary: string;
  readonly slug: string;
  readonly follows: boolean;
  readonly state: EssayState;
  readonly liveSlug: string | null;
  readonly standing: Standing;
  readonly reason?: string;
};

type Draft = {
  op: "save";
  id: string;
  title: string;
  content: JSONContent;
  date: string;
  tags: string;
  summary: string;
  slug: string;
  follows: boolean;
  state: EssayState;
};

type Held = { readonly path: string; readonly reason: string; readonly unsaved: boolean };
type Stored = { slug: string; state: EssayState; held: readonly Held[] };
type Seen = { standing: Standing; reason?: string; liveSlug: string | null };

const SAVE_URL = "/writing/save";
const HELD_KEY = "essay-held";
const WORDS_A_MINUTE = 220;

const MODES = [
  { value: "write", label: "Write" },
  { value: "read", label: "Read" },
] as const;

const STATES = [
  { value: "draft", label: "Draft" },
  { value: "ready", label: "Ready" },
] as const;

const written = (node: JSONContent): string => {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak" || node.type === "note") return " ";
  const inline = node.content?.some((child) => child.type === "text") ?? false;
  return (node.content ?? []).map(written).join(inline ? "" : " ");
};

/** The words of the text itself, without its notes, and the minutes they take to read. */
export function lengthLine(content: JSONContent): string {
  const words = written(content).split(/\s+/).filter(Boolean).length;
  const minutes = Math.max(1, Math.round(words / WORDS_A_MINUTE));
  return `${words.toLocaleString("en-US")} ${words === 1 ? "word" : "words"}, about ${minutes} min to read`;
}

/** One sentence on what visitors see, from the stored state and where it stands on the site. */
export function standingLine(state: EssayState, standing: Standing, reason?: string): string {
  if (standing === "unreadable") return reason ?? "Your site cannot show this essay as it is.";
  const next = "next time you press Make it live.";
  if (state === "ready") {
    return standing === "live" ? "Visitors can read this." : `Goes out ${next}`;
  }
  if (standing === "leaving") return `Leaves your site ${next}`;
  if (standing === "live") return "Visitors can read the version that is live.";
  return standing === "unknown" ? "Your site could not be asked." : "Only you can see it.";
}

const two = (part: number) => String(part).padStart(2, "0");
const todayHere = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
};

const newId = (): string => crypto.getRandomValues(new Uint32Array(4)).join("-");

function Address({
  site,
  slug,
  liveSlug,
  problem,
  onChange,
}: {
  site: string;
  slug: string;
  liveSlug: string | null;
  problem: string | undefined;
  onChange: (slug: string) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const done = () => {
    if (typed !== null && typed.trim() !== slug) onChange(typed.trim());
    setTyped(null);
  };
  const shown = problem !== undefined || (liveSlug !== null && slug !== liveSlug);
  return (
    <div className="es-address">
      {typed === null ? (
        <p className="adm-sm adm-mut">
          <span className="es-url">{`${site}/writing/${slug}`}</span>
          <Button kind="ghost" onClick={() => setTyped(slug)}>
            Change address
          </Button>
        </p>
      ) : (
        <TextField
          label="Address"
          placeholder="my-essay"
          hint={`${site}/writing/`}
          value={typed}
          autoFocus
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={done}
          onKeyDown={(event) => {
            if (event.key === "Enter") done();
            if (event.key === "Escape") setTyped(null);
          }}
        />
      )}
      {shown && problem === undefined ? (
        <p className="adm-sm adm-mut">
          The old link keeps working: it sends visitors to the new one.
        </p>
      ) : null}
      {problem === undefined ? null : (
        <p className="es-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

function Remove({
  live,
  busy,
  onRemove,
}: {
  live: boolean;
  busy: boolean;
  onRemove: () => Promise<string | null>;
}) {
  const [asked, setAsked] = useState(false);
  const [going, setGoing] = useState(false);
  const [refused, setRefused] = useState("");
  const keep = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  useEffect(() => {
    if (asked) keep.current?.focus();
    else if (was.current) opener.current?.focus();
    was.current = asked;
  }, [asked]);
  const remove = async () => {
    setGoing(true);
    setRefused("");
    const told = await onRemove();
    if (told === null) return;
    setGoing(false);
    setRefused(told);
  };
  if (!asked) {
    return (
      <button type="button" ref={opener} className="es-remove" onClick={() => setAsked(true)}>
        Remove this essay
      </button>
    );
  }
  return (
    <fieldset className="es-confirm" aria-label="Remove this essay">
      <p className="adm-sm">
        {live
          ? "It is gone from here at once. Visitors can still read it until the next Make it live."
          : "It is gone for good. Visitors never saw it."}
      </p>
      <div className="adm-notice-actions">
        <Button aria-disabled={going || busy} onClick={() => (going || busy ? null : remove())}>
          {going ? "Removing..." : "Remove it"}
        </Button>
        <button type="button" ref={keep} className="adm-btn" onClick={() => setAsked(false)}>
          Keep it
        </button>
      </div>
      {refused ? (
        <p className="es-problem" role="alert">
          {refused}
        </p>
      ) : null}
    </fieldset>
  );
}

/**
 * One essay: the sheet it is written on or read from, and beside it its status and details.
 * Everything saves by itself. `read` is the server's drawing of the saved copy `readVersion`.
 */
export function EssayScreen({
  essay,
  site,
  read,
  readVersion,
  fresh = false,
}: {
  essay: EssayData;
  site: string;
  read: ReactNode;
  readVersion: string | null;
  fresh?: boolean;
}) {
  const router = useRouter();
  const [stored, setStored] = useState<Stored>({ slug: essay.slug, state: essay.state, held: [] });
  const [seen, setSeen] = useState<Seen>({
    standing: essay.standing,
    reason: essay.reason,
    liveSlug: essay.liveSlug,
  });
  const [initial] = useState<Draft>(() => ({
    op: "save",
    id: essay.id,
    title: essay.title,
    content: essay.content,
    date: essay.date,
    tags: essay.tags,
    summary: essay.summary,
    slug: essay.slug,
    follows: essay.follows,
    state: essay.state,
  }));
  const saving = useSave<Draft, Stored>({
    url: SAVE_URL,
    value: initial,
    version: essay.version,
    adopt: (draft, answer) => {
      setStored(answer);
      return draft.follows ? { ...draft, slug: answer.slug } : draft;
    },
  });
  const { value, status, version, problems } = saving;
  const [mode, setMode] = useState<"write" | "read">(readVersion === null ? "write" : "read");
  const latest = useRef(value);
  latest.current = value;
  const gone = useRef(false);
  const removed = useRef(false);

  const change = (patch: Partial<Draft>) => {
    if (removed.current) return;
    latest.current = { ...latest.current, ...patch };
    saving.edit(latest.current);
  };
  const sheetChanged = ({ title, content }: Essay) => {
    change({ title, content });
    if (gone.current) saving.save();
  };

  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (fresh) sheet.current?.querySelector<HTMLElement>(".ed-title")?.focus();
  }, [fresh]);

  const unsaved = stored.held.some((each) => each.unsaved);
  useEffect(() => {
    if (!unsaved) return;
    pageSaves.report(HELD_KEY, "field", { quiet: true });
    const { beforeUnload, click } = leaveGuard(
      () => true,
      (question) => window.confirm(question),
    );
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    return () => {
      pageSaves.forget(HELD_KEY);
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
    };
  }, [unsaved]);

  const asked = useRef(essay.version);
  useEffect(() => {
    if (status !== "saved" || version === null || version === asked.current) return;
    asked.current = version;
    let stale = false;
    fetch(`/writing/${essay.id}/state`)
      .then((response) => (response.ok ? response.json() : null))
      .then((found: Seen | null) => {
        if (found && !stale) setSeen(found);
      })
      .catch(() => {
        if (!stale) setSeen((before) => ({ ...before, standing: "unknown" }));
      });
    return () => {
      stale = true;
    };
  }, [essay.id, status, version]);

  const drawn = useRef(readVersion);
  useEffect(() => {
    if (mode !== "read" || status !== "saved" || version === null) return;
    if (version === readVersion || drawn.current === version) return;
    drawn.current = version;
    router.replace(`/writing/${essay.id}?view=read&at=${version}`, { scroll: false });
  }, [mode, status, version, readVersion, router, essay.id]);

  const choose = (next: "write" | "read") => {
    setMode(next);
    if (next === "read") saving.save();
    else window.history.replaceState(null, "", `/writing/${essay.id}`);
  };

  const remove = async (): Promise<string | null> => {
    const reply = await postSave<object, object>(SAVE_URL)({
      save: newId(),
      version: saving.version,
      value: { op: "remove", id: essay.id },
    });
    if (reply.kind === "lost") return reply.message;
    if (reply.answer.status === "conflict") {
      return "This was changed somewhere else. Reload the page, then remove it.";
    }
    if (reply.answer.status !== "saved") return "It could not be removed. Reload and try again.";
    removed.current = true;
    saving.discard();
    saving.forget();
    router.push("/writing");
    return null;
  };

  const said = new Map(stored.held.map(({ path, reason }) => [path, reason]));
  const problem = (path: string) => problems.get(path) ?? said.get(path);
  const ofText = [...problems]
    .filter(([path]) => path === "body" || path.startsWith("notes"))
    .map(([, reason]) => reason);
  const ofTitle = problem("title");
  const shownState: "draft" | "ready" = value.state === "ready" ? "ready" : "draft";
  const tags = statusTags({
    id: essay.id,
    href: "",
    title: value.title,
    date: value.date || null,
    tags: [],
    ready: stored.state === "ready",
    state: seen.standing,
  });
  const length = useMemo(() => lengthLine(value.content), [value.content]);
  const drawnIsSaved = readVersion === version;

  return (
    <div className="es">
      <div className="es-head">
        <Link className="adm-btn es-back" data-kind="ghost" href="/writing">
          Back to writing
        </Link>
        <Segmented label="Editor mode" options={MODES} value={mode} onChange={choose} />
      </div>
      <div className="ed-beside">
        <div className="es-main" ref={sheet}>
          {status === "failed" || status === "conflict" || ofTitle ? (
            <div className="adm-notice es-notice" role="alert">
              <div>
                <SaveTrouble saving={saving} />
                {ofText.map((reason) => (
                  <p key={reason}>{reason}</p>
                ))}
                {ofTitle ? <p>{ofTitle}</p> : null}
              </div>
            </div>
          ) : null}
          <div hidden={mode !== "write"}>
            {mode === "write" ? <h1 className="adm-hidden">Write an essay</h1> : null}
            <EssayEditor title={essay.title} content={essay.content} onChange={sheetChanged} />
          </div>
          {mode === "read" ? (
            <section className="es-read" aria-label="Read" aria-busy={status === "saving"}>
              {status !== "saved" ? (
                <p className="es-stale" role="status">
                  Your latest changes are not saved yet, so they are not shown here.
                </p>
              ) : drawnIsSaved ? null : (
                <p className="es-stale" role="status">
                  {readVersion === null
                    ? "Drawing the saved copy..."
                    : "This is not the latest saved copy. Reload the page to see it."}
                </p>
              )}
              {read}
            </section>
          ) : null}
        </div>
        <aside className="es-side">
          <Sheet pad className="es-card">
            <div className="adm-bar">
              <h2>Status</h2>
              <span className="es-tags">
                {tags.map(({ tone, words }) => (
                  <Tag key={words} state={tone}>
                    {words}
                  </Tag>
                ))}
              </span>
            </div>
            <Segmented
              label="Status"
              options={STATES}
              value={shownState}
              onChange={(state) =>
                change(state === "ready" && !value.date ? { state, date: todayHere() } : { state })
              }
            />
            <p className="adm-sm adm-mut es-line">
              {value.state === "ready" && stored.state !== "ready" && status === "saved"
                ? "Saved as a draft, because something is still missing."
                : standingLine(stored.state, seen.standing, seen.reason)}
            </p>
            <p className="adm-sm adm-mut es-line">{length}</p>
          </Sheet>
          <Sheet pad className="es-card">
            <TextField
              label="Date"
              type="date"
              value={value.date}
              problem={problem("publishedOn")}
              onChange={(event) => change({ date: event.target.value })}
            />
            <TextField
              label="Tags"
              placeholder="Separate with commas"
              value={value.tags}
              problem={problem("tags")}
              onChange={(event) => change({ tags: event.target.value })}
            />
            <TextArea
              label="Summary"
              placeholder="A sentence or two"
              rows={3}
              value={value.summary}
              problem={problem("summary")}
              onChange={(event) => change({ summary: event.target.value })}
            />
            <Address
              site={site}
              slug={value.slug}
              liveSlug={seen.liveSlug}
              problem={problem("slug")}
              onChange={(slug) => change({ slug, follows: false })}
            />
            <Remove
              live={seen.liveSlug !== null}
              busy={status === "saving" || status === "unsaved"}
              onRemove={remove}
            />
          </Sheet>
        </aside>
      </div>
    </div>
  );
}
