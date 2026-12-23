"use client";

import {
  type FormEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { invariant } from "../lib/invariant";
import { changeSettled } from "./liveCount";
import {
  Button,
  Drawer,
  Empty,
  PageHead,
  SelectField,
  Switch,
  Tag,
  type TagState,
  TextArea,
  TextField,
} from "./parts";
import { DrawerSave } from "./SaveState";
import { pageSaves, type SaveKind } from "./saveStore";
import { postSave, type SaveRequest, type Status, useSave } from "./useSave";

export type Blocked = "private" | "gone" | "withdrawn";
export type ProjectState = "live" | "new" | "edited" | "leaving" | "hidden" | "unreadable";

export type ProjectDetails = {
  slug: string;
  title: string;
  summary: string;
  description: string;
  status: string;
  featured: boolean;
  demoUrl: string;
  links: { label: string; url: string }[];
};

export type ProjectCard = {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly language: string | null;
  readonly shown: boolean;
  readonly blocked: Blocked | null;
  readonly state: ProjectState;
  readonly problems: readonly string[];
  readonly repoName: string | null;
  readonly repoSummary: string;
  readonly details: ProjectDetails;
  readonly version: string;
};

export const STATE_TAGS: Readonly<Record<ProjectState, { tone: TagState; words: string }>> = {
  live: { tone: "live", words: "Live" },
  new: { tone: "new", words: "New" },
  edited: { tone: "edited", words: "Edited" },
  leaving: { tone: "not-live", words: "Leaving at next release" },
  hidden: { tone: "off", words: "Hidden" },
  unreadable: { tone: "not-live", words: "Unreadable" },
};

export const STATUS_CHOICES = [
  { value: "active", label: "Active" },
  { value: "maintained", label: "Maintained" },
  { value: "paused", label: "Paused" },
  { value: "archived", label: "Archived" },
] as const;

const WHY: Readonly<Record<Blocked, string>> = {
  private: "Private on GitHub, so visitors cannot see it.",
  gone: "No longer public on GitHub, so visitors cannot see it.",
  withdrawn: "Withdrawn, so visitors cannot see it.",
};

const SYNC_TIMEOUT_MS = 5 * 60_000;
const SYNC_LOST = "The connection was lost, so the result is not known. Reload the page to see it.";

/** The list with one project a place earlier or later. At either end nothing moves. */
export function swapped(
  cards: readonly ProjectCard[],
  id: string,
  by: -1 | 1,
): readonly ProjectCard[] {
  const at = cards.findIndex((card) => card.id === id);
  invariant(at >= 0, `project ${id} is not on the screen`);
  const here = cards[at];
  const other = cards[at + by];
  if (!here || !other) return cards;
  const next = [...cards];
  next[at] = other;
  next[at + by] = here;
  return next;
}

/**
 * What a switch or move answer leaves behind: what the server holds, and the cards to draw now,
 * or null to keep what is drawn because a later press is still on its way.
 */
export function settled(
  held: readonly ProjectCard[],
  answer: readonly ProjectCard[] | "refused" | null,
  waiting: number,
): { held: readonly ProjectCard[]; show: readonly ProjectCard[] | null } {
  invariant(waiting >= 0, "fewer than none are waiting");
  const next = answer === "refused" || answer === null ? held : answer;
  return { held: next, show: waiting === 0 && answer !== null ? next : null };
}

const newId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

const never = () => () => {};

const useReady = () =>
  useSyncExternalStore(
    never,
    () => true,
    () => false,
  );

type Cards = { cards: ProjectCard[] | null };
type Note = { message: string; again?: () => void };
type Part = "show" | "move";

function Card({
  card,
  first,
  last,
  ready,
  notes,
  unsaved,
  onShow,
  onMove,
  onOpen,
  keep,
  drop,
}: {
  card: ProjectCard;
  first: boolean;
  last: boolean;
  ready: boolean;
  notes: readonly Note[];
  unsaved: boolean;
  onShow: (shown: boolean) => void;
  onMove: (by: -1 | 1) => void;
  onOpen: (opener: HTMLButtonElement) => void;
  keep: (by: -1 | 1, button: HTMLButtonElement | null) => void;
  drop: () => void;
}) {
  const heading = `project-${card.id}`;
  const tag = STATE_TAGS[card.state];
  const move = (by: -1 | 1, end: boolean) => ({
    kind: "ghost" as const,
    "aria-disabled": end || undefined,
    "aria-describedby": heading,
    disabled: !ready,
    ref: (button: HTMLButtonElement | null) => keep(by, button),
    onBlur: (event: { relatedTarget: unknown }) => {
      if (event.relatedTarget) drop();
    },
    onClick: (event: { currentTarget: HTMLButtonElement }) => {
      if (end) return;
      event.currentTarget.focus();
      onMove(by);
    },
  });
  return (
    <li>
      <article
        className="adm-sheet adm-project"
        data-off={!card.shown || undefined}
        aria-labelledby={heading}
      >
        <div className="adm-project-top">
          <h2 id={heading}>
            <button
              type="button"
              className="adm-project-open"
              aria-haspopup="dialog"
              disabled={!ready}
              onClick={(event) => onOpen(event.currentTarget)}
            >
              {card.name}
            </button>
          </h2>
          <Switch
            label={`Show ${card.name}`}
            checked={card.shown}
            disabled={!ready}
            onChange={onShow}
          />
        </div>
        {card.summary ? <p className="adm-project-summary">{card.summary}</p> : null}
        <div className="adm-project-meta">
          {card.language ? (
            <span className="adm-project-language" data-lang={card.language}>
              <i />
              {card.language}
            </span>
          ) : null}
          <Tag state={tag.tone}>{tag.words}</Tag>
        </div>
        {card.blocked ? <p className="adm-project-why">{WHY[card.blocked]}</p> : null}
        {card.problems.map((problem) => (
          <p key={problem} className="adm-project-why">
            {problem}
          </p>
        ))}
        {unsaved ? (
          <p className="adm-project-why">Changes to the details are not saved. Open them again.</p>
        ) : null}
        {notes.map((note) => (
          <div key={note.message} className="adm-project-why" role="alert">
            <p>{note.message}</p>
            {note.again ? <Button onClick={note.again}>Try again</Button> : null}
          </div>
        ))}
        <div className="adm-project-move">
          <Button {...move(-1, first)} icon="up">
            Earlier
          </Button>
          <Button {...move(1, last)} icon="down">
            Later
          </Button>
        </div>
      </article>
    </li>
  );
}

function ProjectDrawer({
  card,
  open,
  onClose,
  onCards,
  onStatus,
}: {
  card: ProjectCard;
  open: boolean;
  onClose: () => void;
  onCards: (cards: ProjectCard[] | null) => void;
  onStatus: (id: string, status: Status) => void;
}) {
  type Value = ProjectDetails & { id: string };
  const saving = useSave<Value, Cards>({
    url: "/projects/save/details",
    value: { id: card.id, ...card.details },
    version: card.version,
    adopt: (draft, stored) => {
      onCards(stored.cards);
      return draft;
    },
  });
  const { value, status, problems } = saving;
  const edit = (patch: Partial<ProjectDetails>) => saving.edit({ ...value, ...patch });
  useEffect(() => onStatus(card.id, status), [card.id, status, onStatus]);
  const close = () => {
    saving.save();
    onClose();
  };
  const field = (path: string) => {
    const reason = problems.get(path);
    const id = `detail-${card.id}-${path}`;
    return {
      input: reason ? { "aria-invalid": true, "aria-describedby": id } : {},
      problem: reason ? (
        <p className="adm-problem" id={id}>
          {reason}
        </p>
      ) : null,
    };
  };
  const link = (at: number, patch: Partial<ProjectDetails["links"][number]>) =>
    edit({ links: value.links.map((each, n) => (n === at ? { ...each, ...patch } : each)) });
  const rows = value.links.map((each, at) => ({ each, at, key: `link-${at}` }));
  const slug = field("slug");
  const title = field("title");
  const summary = field("summary");
  const description = field("description");
  const demo = field("demoUrl");
  return (
    <Drawer
      open={open}
      title={card.name}
      onClose={close}
      foot={
        <>
          <DrawerSave saving={saving} open={open} />
          <Button kind="primary" onClick={close}>
            Done
          </Button>
        </>
      }
    >
      <TextField
        label="Title"
        maxLength={120}
        value={value.title}
        placeholder={card.repoName ?? value.slug}
        onChange={(event) => edit({ title: event.target.value })}
        {...title.input}
      />
      {title.problem}
      <TextArea
        label="Summary"
        rows={2}
        maxLength={500}
        value={value.summary}
        placeholder={card.repoSummary}
        onChange={(event) => edit({ summary: event.target.value })}
        {...summary.input}
      />
      {summary.problem}
      <TextArea
        label="Description"
        rows={6}
        value={value.description}
        onChange={(event) => edit({ description: event.target.value })}
        {...description.input}
      />
      {description.problem}
      <SelectField
        label="Status"
        options={STATUS_CHOICES}
        value={value.status}
        onChange={(event) => edit({ status: event.target.value })}
      />
      <div className="adm-project-featured">
        <span>Featured on the home page</span>
        <Switch
          label="Featured on the home page"
          checked={value.featured}
          onChange={(featured) => edit({ featured })}
        />
      </div>
      <TextField
        label="Demo address"
        inputMode="url"
        value={value.demoUrl}
        placeholder="https://"
        onChange={(event) => edit({ demoUrl: event.target.value })}
        {...demo.input}
      />
      {demo.problem}
      <TextField
        label="Web address"
        value={value.slug}
        onChange={(event) => edit({ slug: event.target.value })}
        {...slug.input}
      />
      {slug.problem}
      <fieldset className="adm-project-links">
        <legend>Links</legend>
        {rows.map(({ each, at, key }) => {
          const label = field(`links.${at}.label`);
          const url = field(`links.${at}.url`);
          return (
            <div key={key}>
              <TextField
                label={`Link ${at + 1} name`}
                value={each.label}
                onChange={(event) => link(at, { label: event.target.value })}
                {...label.input}
              />
              {label.problem}
              <TextField
                label={`Link ${at + 1} address`}
                inputMode="url"
                value={each.url}
                placeholder="https://"
                onChange={(event) => link(at, { url: event.target.value })}
                {...url.input}
              />
              {url.problem}
              <Button
                kind="ghost"
                onClick={() => edit({ links: value.links.filter((_, n) => n !== at) })}
              >
                Remove link {at + 1}
              </Button>
            </div>
          );
        })}
        <Button
          icon="plus"
          onClick={() => edit({ links: [...value.links, { label: "", url: "" }] })}
        >
          Add a link
        </Button>
      </fieldset>
    </Drawer>
  );
}

/**
 * The projects screen: one card per repository. The switch and the order save at once, one
 * request after another, and every answer brings the cards as the server now holds them.
 */
export function ProjectsScreen({
  cards: given,
  login: known,
}: {
  cards: readonly ProjectCard[];
  login: string;
}) {
  invariant(
    new Set(given.map((card) => card.id)).size === given.length,
    "a project is listed twice",
  );
  const ready = useReady();
  const [cards, setCards] = useState(given);
  const held = useRef(given);
  const queue = useRef(Promise.resolve());
  const waiting = useRef(0);
  const sends = useRef(new Map<string, number>());
  const [notes, setNotes] = useState<ReadonlyMap<string, Note>>(new Map());
  const [login, setLogin] = useState(known);
  const [asking, setAsking] = useState(known === "");
  const [sync, setSync] = useState<{ running: boolean; ok: boolean; message: string }>({
    running: false,
    ok: true,
    message: "",
  });
  const running = useRef(false);
  const name = useRef<HTMLInputElement>(null);
  const [drawer, setDrawer] = useState<{ open: string | null; last: string | null }>({
    open: null,
    last: null,
  });
  const [statuses, setStatuses] = useState<ReadonlyMap<string, Status>>(new Map());
  const rounds = useRef(new Map<string, number>());
  const pressed = useRef<string | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());

  const publish = useCallback((next: readonly ProjectCard[] | null) => {
    if (!next) return;
    held.current = next;
    setCards(next);
  }, []);
  const onStatus = useCallback(
    (id: string, status: Status) => setStatuses((all) => new Map(all).set(id, status)),
    [],
  );

  useLayoutEffect(() => {
    if (!pressed.current || cards.length === 0) return;
    if (document.activeElement === document.body) buttons.current.get(pressed.current)?.focus();
  }, [cards]);

  useEffect(() => {
    const warn = (event: Event) => {
      if (waiting.current > 0) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  useEffect(() => {
    pageSaves.report("projects", "saved");
    return () => pageSaves.forget("projects");
  }, []);

  const noted = (at: string, note: Note | null) =>
    setNotes((all) => {
      const next = new Map(all);
      if (note) next.set(at, note);
      else next.delete(at);
      return next;
    });

  function send(id: string, part: Part, request: SaveRequest<unknown>): void {
    const at = `${part}:${id}`;
    const source = `project-${at}`;
    const failure = `project-failed-${at}`;
    const tally = (by: 1 | -1) => {
      const left = (sends.current.get(source) ?? 0) + by;
      sends.current.set(source, left);
      return left;
    };
    waiting.current += 1;
    tally(1);
    noted(at, null);
    pageSaves.forget(failure);
    pageSaves.report(source, "saving");
    queue.current = queue.current.then(async () => {
      const reply = await postSave<unknown, Cards>(`/projects/save/${part}`)(request);
      waiting.current -= 1;
      const again = () => send(id, part, request);
      const saved = reply.kind === "answer" && reply.answer.status === "saved";
      const after = settled(
        held.current,
        reply.kind === "answer" && reply.answer.status === "saved"
          ? reply.answer.value.cards
          : "refused",
        waiting.current,
      );
      held.current = after.held;
      if (after.show) setCards(after.show);
      const settle = () => {
        if (tally(-1) > 0) return;
        pageSaves.report(source, "saved");
        pageSaves.forget(source);
      };
      if (saved) return settle();
      const fail = (kind: SaveKind, note: Note) => {
        noted(at, note);
        pageSaves.report(failure, kind, { quiet: true });
        settle();
      };
      if (reply.kind === "lost") {
        const message = reply.retry
          ? "Could not reach the dashboard, so this may not be saved."
          : reply.message;
        fail(reply.retry ? "lost" : "refused", { message, again });
      } else if (reply.answer.status === "invalid") {
        const message = reply.answer.problems.map((each) => each.reason).join(" ");
        fail("refused", { message });
      } else if (reply.answer.status === "unexpected") {
        const message = `Something went wrong and this was not saved. Reference: ${reply.answer.id}`;
        fail("refused", { message, again });
      } else {
        const kind = reply.answer.status === "conflict" ? "conflict" : "refused";
        fail(kind, { message: "This project changed or is gone. Reload the page." });
      }
    });
  }

  const request = (value: unknown) => ({ save: newId(), version: null, value });

  const show = (id: string, shown: boolean) => {
    setCards((all) => all.map((card) => (card.id === id ? { ...card, shown } : card)));
    send(id, "show", request({ id, shown }));
  };
  const move = (id: string, by: -1 | 1) => {
    pressed.current = `${id}:${by}`;
    setCards((all) => swapped(all, id, by));
    send(id, "move", request({ id, by }));
  };

  async function syncNow(event?: FormEvent): Promise<void> {
    event?.preventDefault();
    if (running.current) return;
    if (login.trim() === "") {
      setAsking(true);
      setSync({ running: false, ok: false, message: "Write your GitHub name first." });
      name.current?.focus();
      return;
    }
    running.current = true;
    setSync({ running: true, ok: true, message: "Asking GitHub for your repositories." });
    try {
      const response = await fetch("/projects/save/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ login: login.trim() }),
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      });
      const answer = (await response.json()) as { ok: boolean; message: string } & Cards;
      publish(answer.cards);
      if (answer.ok) setAsking(false);
      setSync({ running: false, ok: answer.ok, message: answer.message });
    } catch {
      setSync({ running: false, ok: false, message: SYNC_LOST });
    } finally {
      running.current = false;
      changeSettled();
    }
  }

  const openDrawer = (id: string, opener: HTMLButtonElement) => {
    opener.focus();
    if ((statuses.get(id) ?? "saved") === "saved") {
      rounds.current.set(id, (rounds.current.get(id) ?? 0) + 1);
    }
    setDrawer({ open: id, last: id });
  };
  const closeDrawer = () => setDrawer((now) => ({ ...now, open: null }));
  const mounted = cards.filter(
    (card) => card.id === drawer.last || (statuses.get(card.id) ?? "saved") !== "saved",
  );

  return (
    <>
      <PageHead
        title="Projects"
        note={
          <>
            Synced from GitHub. Switch on the ones visitors should see.
            {asking ? null : (
              <>
                {" "}
                <button
                  type="button"
                  className="adm-project-account"
                  aria-label={`Account: ${login}. Change the GitHub name`}
                  onClick={() => setAsking(true)}
                >
                  Account: {login}
                </button>
              </>
            )}
          </>
        }
      >
        <Button
          disabled={!ready}
          aria-disabled={sync.running || undefined}
          onClick={() => void syncNow()}
        >
          {sync.running ? "Syncing" : "Sync now"}
        </Button>
      </PageHead>
      {asking ? (
        <form className="adm-project-login" onSubmit={(event) => void syncNow(event)}>
          <TextField
            label="GitHub name"
            ref={name}
            placeholder="your-github-name"
            value={login}
            maxLength={39}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setLogin(event.target.value)}
          />
        </form>
      ) : null}
      <p className="adm-project-result" role="status">
        {sync.ok ? sync.message : ""}
      </p>
      {sync.ok ? null : (
        <p className="adm-project-result" role="alert">
          {sync.message}
        </p>
      )}
      {cards.length === 0 ? (
        <Empty>No projects yet. Write your GitHub name and press Sync now.</Empty>
      ) : (
        <ul className="adm-projects">
          {cards.map((card, at) => {
            const status = statuses.get(card.id);
            return (
              <Card
                key={card.id}
                card={card}
                first={at === 0}
                last={at === cards.length - 1}
                ready={ready}
                notes={["show", "move"].flatMap((part) => notes.get(`${part}:${card.id}`) ?? [])}
                unsaved={drawer.open !== card.id && (status === "failed" || status === "conflict")}
                onShow={(shown) => show(card.id, shown)}
                onMove={(by) => move(card.id, by)}
                onOpen={(opener) => openDrawer(card.id, opener)}
                keep={(by, button) => {
                  if (button) buttons.current.set(`${card.id}:${by}`, button);
                }}
                drop={() => {
                  pressed.current = null;
                }}
              />
            );
          })}
        </ul>
      )}
      {mounted.map((card) => (
        <ProjectDrawer
          key={`${card.id}:${rounds.current.get(card.id) ?? 0}`}
          card={card}
          open={drawer.open === card.id}
          onClose={closeDrawer}
          onCards={publish}
          onStatus={onStatus}
        />
      ))}
    </>
  );
}
