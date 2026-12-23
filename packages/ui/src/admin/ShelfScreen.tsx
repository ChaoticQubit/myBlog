"use client";

import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { invariant } from "../lib/invariant";
import { SHELF_KINDS, type ShelfKind } from "../lib/shelf";
import {
  Button,
  Cover,
  type CoverLook,
  coversFor,
  Drawer,
  Empty,
  PageHead,
  Segmented,
  SelectField,
  Sheet,
  Switch,
  Tag,
  type TagState,
  TextField,
} from "./parts";
import { DrawerSave } from "./SaveState";
import { pageSaves, type SaveKind } from "./saveStore";
import { postSave, type Reply, useSave } from "./useSave";

export type ShelfFields = {
  kind: ShelfKind;
  title: string;
  creator: string;
  url: string;
  note: string;
  startedOn: string;
  finishedOn: string;
  position: string;
  hidden: boolean;
};

type ItemTag = "live" | "new" | "edited" | "leaving" | "hidden" | "unreadable" | "unknown";

export type ShelfItem = {
  id: string;
  version: string;
  fields: ShelfFields;
  state: ItemTag;
  reason?: string;
};

export type ShelfData = { entries: ShelfItem[] };

type Stored = { id: string; shelf: ShelfData | null };
type Draft = ShelfFields & { op: "save"; id: string | null };
export type Status = "now" | "finished" | "undated";
type Way = "earlier" | "later";

const WORDS: Readonly<
  Record<ShelfKind, { one: string; many: string; filter: string; doing: string }>
> = {
  book: { one: "Book", many: "books", filter: "Books", doing: "Reading now" },
  film: { one: "Film", many: "films", filter: "Films", doing: "Watching now" },
  game: { one: "Game", many: "games", filter: "Games", doing: "Playing now" },
};

export const TAGS: Readonly<Record<ItemTag, { tone: TagState; words: string }>> = {
  live: { tone: "live", words: "Live" },
  new: { tone: "new", words: "New, not live" },
  edited: { tone: "edited", words: "Edited, not live" },
  hidden: { tone: "off", words: "Hidden" },
  leaving: { tone: "not-live", words: "Leaving at the next release" },
  unreadable: { tone: "not-live", words: "Unreadable" },
  unknown: { tone: "off", words: "State unknown" },
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function statusOf({ startedOn, finishedOn }: ShelfFields): Status {
  if (finishedOn) return "finished";
  return startedOn ? "now" : "undated";
}

/**
 * The dates that make `status` true, keeping any that already agree with it.
 */
export function withStatus<T extends ShelfFields>(fields: T, status: Status, today: string): T {
  invariant(DAY.test(today), "today is not a date");
  const { startedOn, finishedOn } = fields;
  if (status === "undated") return { ...fields, startedOn: "", finishedOn: "" };
  if (status === "now") return { ...fields, startedOn: startedOn || today, finishedOn: "" };
  return { ...fields, finishedOn: finishedOn || (startedOn > today ? startedOn : today) };
}

export function shelfGroups(entries: readonly ShelfItem[]): Record<Status, ShelfItem[]> {
  const groups: Record<Status, ShelfItem[]> = { now: [], finished: [], undated: [] };
  for (const entry of entries) groups[statusOf(entry.fields)].push(entry);
  return groups;
}

export function neighbours(group: readonly ShelfItem[], id: string) {
  const at = group.findIndex((entry) => entry.id === id);
  return {
    earlier: at > 0 ? group[at - 1]?.id : undefined,
    later: at >= 0 ? group[at + 1]?.id : undefined,
  };
}

export function countLine(count: number): string {
  invariant(Number.isInteger(count) && count >= 0, "a count of entries is a whole number");
  if (count === 0) return "Nothing on the shelf yet";
  return count === 1 ? "1 book, film or game" : `${count} books, films and games`;
}

const UNTIL = "until the next Make it live.";

/**
 * What the drawer says about who sees the entry, as the switch and the live site have it now.
 */
export function visitorsLine({
  state,
  hidden,
  saved,
  kept,
}: {
  state: ItemTag | undefined;
  hidden: boolean;
  saved: boolean;
  kept?: boolean;
}): string {
  if (kept !== undefined && kept !== hidden) {
    return `Not saved yet. ${visitorsLine({ state, hidden: kept, saved: true })}`;
  }
  if (state === undefined && hidden) return "Visitors cannot see this. New entries start hidden.";
  if (!hidden) {
    return state === "live" && saved
      ? "Visitors can see this."
      : "Visitors see this after the next Make it live.";
  }
  if (state === "new" || state === "hidden") return "Visitors cannot see this.";
  return state === "unreadable" || state === "unknown"
    ? `Visitors may still see it ${UNTIL}`
    : `Visitors still see it ${UNTIL}`;
}

const two = (part: number) => String(part).padStart(2, "0");
function todayHere(): string {
  const now = new Date();
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

const newId = (): string => crypto.getRandomValues(new Uint32Array(4)).join("-");

function StateTag({ entry }: { entry: ShelfItem }) {
  const { tone, words } = TAGS[entry.state];
  return (
    <>
      <Tag state={tone}>{words}</Tag>
      {entry.reason ? (
        <span className="adm-sm adm-mut adm-shelf-reason">{entry.reason}</span>
      ) : null}
    </>
  );
}

type Removal = "no" | "asked" | "going";

const sent = (op: "move" | "remove", id: string | null) => `shelf-${op}-${id}`;

export function EntryForm({
  url,
  entry,
  kind,
  look,
  around,
  focus,
  closer,
  onStored,
  onMoved,
  onClose,
}: {
  url: string;
  entry: ShelfItem | undefined;
  kind: ShelfKind;
  look: CoverLook | undefined;
  around: { earlier?: string; later?: string };
  focus: Way | undefined;
  closer: RefObject<() => void>;
  onStored: (stored: Stored) => void;
  onMoved: (stored: Stored, way: Way) => void;
  onClose: (removed?: string) => void;
}) {
  const [initial] = useState<Draft>(() =>
    entry
      ? { op: "save", id: entry.id, ...entry.fields }
      : {
          op: "save",
          id: null,
          kind,
          title: "",
          creator: "",
          url: "",
          note: "",
          startedOn: todayHere(),
          finishedOn: "",
          position: "0",
          hidden: true,
        },
  );
  const saving = useSave<Draft, Stored>({
    url,
    value: initial,
    version: entry?.version ?? null,
    adopt: (draft, stored) => {
      onStored(stored);
      return { ...draft, id: stored.id };
    },
  });
  const { value, status, problems, edit } = saving;
  const [closing, setClosing] = useState(false);
  const [stuck, setStuck] = useState(false);
  const [removal, setRemoval] = useState<Removal>("no");
  const [refused, setRefused] = useState("");
  const [moving, setMoving] = useState(false);
  const movers = useRef<HTMLDivElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const unstored = value.id === null;

  closer.current = () => {
    const thrownAway = unstored && !value.title.trim();
    if (thrownAway) saving.forget();
    if (status === "saved" || thrownAway) return onClose();
    setClosing(true);
    saving.save();
  };
  useEffect(() => {
    if (!closing) return;
    if (status === "saved") onClose();
    else if (status === "failed" || status === "conflict") {
      setClosing(false);
      setStuck(true);
    }
  }, [closing, status, onClose]);

  useEffect(() => {
    if (!focus) return;
    const buttons = [...(movers.current?.querySelectorAll("button") ?? [])];
    const wanted = buttons[focus === "earlier" ? 0 : 1];
    (wanted?.disabled ? buttons.find((button) => !button.disabled) : wanted)?.focus();
  }, [focus]);
  useEffect(() => {
    if (removal === "asked") keep.current?.focus();
  }, [removal]);

  async function send(
    op: "move" | "remove",
    request: { version: string | null; value: object },
    done: (stored: Stored) => void,
  ): Promise<void> {
    setRefused("");
    const told = (kind: SaveKind) =>
      pageSaves.report(sent(op, value.id), kind, { quiet: kind !== "saved" });
    told("saving");
    const reply: Reply<Stored> = await postSave<object, Stored>(url)({ save: newId(), ...request });
    if (reply.kind === "answer" && reply.answer.status === "saved") {
      done(reply.answer.value);
      if (op === "remove") return onClose(sent(op, value.id));
      told("saved");
      return pageSaves.forget(sent(op, value.id));
    }
    if (reply.kind === "lost") {
      told(reply.retry ? "lost" : "refused");
      return setRefused(reply.message);
    }
    told(reply.answer.status === "conflict" ? "conflict" : "refused");
    setRefused(
      reply.answer.status === "conflict"
        ? "This was changed somewhere else. Reload the page and try again."
        : reply.answer.status === "not_found"
          ? "This no longer exists. Reload the page."
          : "That did not work. Reload the page and try again.",
    );
  }

  async function move(way: Way) {
    const other = around[way];
    if (!other || !value.id) return;
    setMoving(true);
    const where = way === "earlier" ? "before" : "after";
    const request = { version: null, value: { op: "move", id: value.id, other, where } };
    await send("move", request, (stored) => onMoved(stored, way));
    setMoving(false);
  }

  async function remove() {
    if (!entry) return;
    setRemoval("going");
    const request = { version: entry.version, value: { op: "remove", id: entry.id } };
    await send("remove", request, (stored) => {
      saving.forget();
      pageSaves.forget(sent("move", entry.id));
      onStored(stored);
    });
    setRemoval("asked");
  }

  const field = (name: keyof ShelfFields) => ({
    value: String(value[name]),
    onChange: (event: { target: { value: string } }) =>
      edit({ ...value, [name]: event.target.value }),
    "aria-invalid": problems.has(name) || undefined,
    "aria-describedby": problems.has(name) ? `adm-shelf-${name}` : undefined,
  });
  const problem = (name: keyof ShelfFields) =>
    problems.has(name) ? (
      <p className="adm-shelf-problem" id={`adm-shelf-${name}`}>
        {problems.get(name)}
      </p>
    ) : null;

  const seen = entry && !["new", "hidden"].includes(entry.state);
  const visitors = visitorsLine({
    state: unstored ? undefined : (entry?.state ?? "unknown"),
    hidden: value.hidden,
    saved: status === "saved",
    kept: status === "failed" || status === "conflict" ? (entry?.fields.hidden ?? true) : undefined,
  });
  const movable = !unstored && status === "saved" && !moving && removal === "no";

  return (
    <>
      <div className="adm-shelf-preview">
        <Cover
          title={value.title}
          by={value.creator}
          look={entry?.fields.title === value.title ? look : undefined}
        />
      </div>
      <div className="adm-shelf-fields">
        <TextField label="Title" required {...field("title")} />
        {problem("title")}
        <TextField label="Author, director or studio" {...field("creator")} />
        {problem("creator")}
        <SelectField
          label="Kind"
          options={SHELF_KINDS.map((each) => ({ value: each, label: WORDS[each].one }))}
          {...field("kind")}
        />
        {problem("kind")}
        <SelectField
          label="Status"
          options={[
            { value: "now", label: "Now" },
            { value: "finished", label: "Finished" },
            { value: "undated", label: "No dates" },
          ]}
          value={statusOf(value)}
          onChange={(event) => edit(withStatus(value, event.target.value as Status, todayHere()))}
        />
        <TextField label="Started" type="date" {...field("startedOn")} />
        {problem("startedOn")}
        <TextField label="Finished on" type="date" {...field("finishedOn")} />
        {problem("finishedOn")}
        <TextField label="Link" type="url" placeholder="https://" {...field("url")} />
        {problem("url")}
        <TextField label="Note" {...field("note")} />
        {problem("note")}
        <TextField label="Order" type="number" min={0} max={9999} {...field("position")} />
        {problem("position")}
        <div className="adm-shelf-move" ref={movers}>
          <Button
            kind="ghost"
            icon="up"
            disabled={!movable || !around.earlier}
            onClick={() => move("earlier")}
          >
            Move earlier
          </Button>
          <Button
            kind="ghost"
            icon="down"
            disabled={!movable || !around.later}
            onClick={() => move("later")}
          >
            Move later
          </Button>
        </div>
        <div className="adm-shelf-show">
          <Switch
            label="Show to visitors"
            checked={!value.hidden}
            onChange={(shown) => edit({ ...value, hidden: !shown })}
          />
          <span>
            <strong>Show to visitors</strong>
            <span className="adm-sm adm-mut">{visitors}</span>
          </span>
        </div>
      </div>
      <div className="adm-shelf-end">
        <DrawerSave
          saving={saving}
          open
          explained={refused !== ""}
          note={
            unstored && status === "saved"
              ? "Not saved yet. It is stored once it has a title."
              : undefined
          }
        />
        {stuck && status === "failed" && [...problems.keys()].some((path) => path !== "") ? (
          <div>
            <Button onClick={saving.reload}>Discard mine and reload</Button>
          </div>
        ) : null}
        {refused ? (
          <p className="adm-shelf-problem" role="alert">
            {refused}
          </p>
        ) : null}
        <footer>
          {removal === "no" ? (
            <>
              <Button kind="primary" onClick={() => closer.current()}>
                Done
              </Button>
              {entry ? (
                <Button kind="ghost" onClick={() => setRemoval("asked")}>
                  Remove
                </Button>
              ) : null}
            </>
          ) : (
            <fieldset className="adm-shelf-remove" aria-label="Remove this entry">
              <p>
                Remove it from the shelf?{" "}
                {seen
                  ? "Visitors still see it until the next Make it live."
                  : "Visitors have never seen it."}
              </p>
              <Button
                kind="primary"
                disabled={removal === "going" || status === "saving"}
                onClick={remove}
              >
                Yes, remove it
              </Button>
              <button
                type="button"
                className="adm-btn"
                data-kind="ghost"
                ref={keep}
                onClick={() => setRemoval("no")}
              >
                Keep it
              </button>
            </fieldset>
          )}
        </footer>
      </div>
    </>
  );
}

type Open = { key: number; id: string | null; focus?: Way };

export function ShelfScreen({ data, saveUrl }: { data: ShelfData; saveUrl: string }) {
  const [entries, setEntries] = useState(data.entries);
  const [filter, setFilter] = useState<ShelfKind | "all">("all");
  const [open, setOpen] = useState<Open | null>(null);
  const [said, setSaid] = useState("");
  const opened = useRef(0);
  const closer = useRef<() => void>(() => {});
  const [removed, setRemoved] = useState<string | null>(null);

  useEffect(() => {
    if (!removed || open) return;
    pageSaves.report(removed, "saved");
    pageSaves.forget(removed);
    setRemoved(null);
  }, [removed, open]);

  useEffect(() => {
    pageSaves.report("shelf", "saved");
    return () => pageSaves.forget("shelf");
  }, []);

  const groups = shelfGroups(entries);
  const looks = new Map<string, CoverLook>();
  for (const group of Object.values(groups)) {
    const covers = coversFor(group.map((each) => each.fields));
    for (const [at, each] of group.entries()) looks.set(each.id, covers[at] as CoverLook);
  }
  const shown = (group: ShelfItem[]) =>
    group.filter((each) => filter === "all" || each.fields.kind === filter);
  const now = shown(groups.now);
  const finished = shown(groups.finished);
  const undated = shown(groups.undated);
  const entry = entries.find((each) => each.id === open?.id);
  const around = [now, finished, undated]
    .map((group) => neighbours(group, open?.id ?? ""))
    .find((each) => each.earlier || each.later);

  const show = (id: string | null) => {
    opened.current += 1;
    setSaid("");
    setOpen({ key: opened.current, id });
  };
  const close = useCallback((gone?: string) => {
    if (gone) setRemoved(gone);
    setOpen(null);
  }, []);
  const stored = (key: number) => (answer: Stored) => {
    const { shelf } = answer;
    setEntries((before) =>
      shelf
        ? shelf.entries
        : before.map((each) => (each.id === answer.id ? { ...each, state: "unknown" } : each)),
    );
    setOpen((at) => (at && at.key === key && at.id === null ? { ...at, id: answer.id } : at));
  };
  const moved = (key: number) => (answer: Stored, way: Way) => {
    stored(key)(answer);
    opened.current += 1;
    setSaid(`Moved ${way}.`);
    setOpen({ key: opened.current, id: answer.id, focus: way });
  };

  const cover = (each: ShelfItem, small?: boolean) => (
    <Cover
      title={each.fields.title}
      by={each.fields.creator}
      look={looks.get(each.id)}
      small={small}
    />
  );
  const covers = (group: ShelfItem[]) => (
    <div className="adm-shelf-grid">
      {group.map((each) => (
        <button type="button" key={each.id} onClick={() => show(each.id)}>
          {cover(each)}
          <StateTag entry={each} />
        </button>
      ))}
    </div>
  );
  const kindShown = filter === "all" ? null : WORDS[filter];

  return (
    <>
      <PageHead title="Shelf" note={countLine(entries.length)}>
        <Button kind="primary" icon="plus" onClick={() => show(null)}>
          Add to shelf
        </Button>
      </PageHead>
      <div className="adm-shelf-filter">
        <Segmented
          label="Show"
          options={[
            { value: "all", label: "All" },
            ...SHELF_KINDS.map((each) => ({ value: each, label: WORDS[each].filter })),
          ]}
          value={filter}
          onChange={setFilter}
        />
      </div>
      {entries.length === 0 ? (
        <Sheet>
          <Empty>
            Nothing on the shelf yet. Press Add to shelf to put your first book, film or game here.
          </Empty>
        </Sheet>
      ) : now.length + finished.length + undated.length === 0 ? (
        <Sheet>
          <Empty>
            No {kindShown?.many} on the shelf yet. Press Add to shelf to add one, or choose All.
          </Empty>
        </Sheet>
      ) : (
        <>
          {now.length > 0 ? (
            <div className="adm-shelf-now">
              {now.map((each) => (
                <button
                  type="button"
                  className="adm-sheet"
                  key={each.id}
                  onClick={() => show(each.id)}
                >
                  {cover(each, true)}
                  <span className="adm-row-text">
                    <span className="adm-sm adm-mut">{WORDS[each.fields.kind].doing}</span>
                    <h2>{each.fields.title}</h2>
                    {each.fields.creator ? <p className="adm-mut">{each.fields.creator}</p> : null}
                    <StateTag entry={each} />
                  </span>
                </button>
              ))}
            </div>
          ) : null}
          <h2 className="adm-section adm-shelf-heading">Finished</h2>
          {finished.length > 0 ? (
            covers(finished)
          ) : (
            <p className="adm-mut">
              Nothing finished yet. Open an entry and set its status to Finished.
            </p>
          )}
          {undated.length > 0 ? (
            <>
              <h2 className="adm-section adm-shelf-heading">No dates yet</h2>
              {covers(undated)}
            </>
          ) : null}
        </>
      )}
      <p className="adm-shelf-said" role="status">
        {said}
      </p>
      <Drawer
        open={open !== null}
        title={entry?.fields.title ?? "Add to shelf"}
        onClose={() => closer.current()}
      >
        {open ? (
          <EntryForm
            key={open.key}
            url={saveUrl}
            entry={entry}
            kind={filter === "all" ? "book" : filter}
            look={open.id ? looks.get(open.id) : undefined}
            around={around ?? {}}
            focus={open.focus}
            closer={closer}
            onStored={stored(open.key)}
            onMoved={moved(open.key)}
            onClose={close}
          />
        ) : null}
      </Drawer>
    </>
  );
}
