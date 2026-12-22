import assert from "node:assert/strict";
import type { Connection } from "@myblog/db/client";
import { toLive } from "@myblog/site/live";
import { itemStates } from "@myblog/site/states";
import { readWorking } from "@myblog/site/working";
import type { ShelfData, ShelfItem } from "@myblog/ui/admin/ShelfScreen";
import type { Problem, SaveAnswer } from "@myblog/ui/admin/useSave";
import { SHELF_KINDS, type ShelfEntry, type ShelfKind, snapshotShelf } from "@myblog/ui/lib/shelf";
import { type ActionDeps, action, type Parsed, type SaveOutcome, type Tx } from "./action.ts";
import { type Database, withDatabase } from "./database.ts";
import { appendShelfSnapshot } from "./essays.ts";
import { cleanText, MAX_POSITION } from "./github-sync.ts";

export const MAX_TITLE = 300;
export const MAX_CREATOR = 300;
export const MAX_NOTE = 2000;
export const MAX_URL = 2000;

export type MediaRow = {
  id: number;
  kind: ShelfKind;
  title: string;
  creator: string | null;
  url: string | null;
  note: string | null;
  startedOn: string | null;
  finishedOn: string | null;
  position: number;
  hidden: boolean;
  version: string;
};

export type MediaInput = {
  id: unknown;
  kind: unknown;
  title: unknown;
  creator: unknown;
  url: unknown;
  note: unknown;
  startedOn: unknown;
  finishedOn: unknown;
  position: unknown;
  hidden: unknown;
  version: unknown;
};

export type ParsedMedia = Omit<MediaRow, "id" | "version"> & {
  id: number | null;
  version: string | null;
};
export type Failure = { ok: false; reason: string; status?: 400 | 409 };
export type ParseResult = { ok: true; value: ParsedMedia } | Failure;
export type SaveResult = { ok: true } | Failure;

const VERSION_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?[+-]\d{2}(?::\d{2})?$/;
const ID_PATTERN = /^[1-9]\d{0,14}$/;
const POSITION_PATTERN = /^\d{1,4}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const FORBIDDEN_LINK_CHARS = /[\p{Cc}\s\u202a-\u202e\u2066-\u2069\u200b-\u200d\ufeff]/u;

function validDate(value: unknown): { ok: true; date: string | null } | { ok: false } {
  if (typeof value !== "string" || value.trim() === "") return { ok: true, date: null };
  const text = value.trim();
  const match = DATE_PATTERN.exec(text);
  if (match === null || Number(match[1]) < 1) return { ok: false };
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    return { ok: false };
  }
  return { ok: true, date: text };
}

function httpsUrl(value: unknown): { ok: true; url: string | null } | { ok: false; long?: true } {
  if (typeof value !== "string" || value.trim() === "") return { ok: true, url: null };
  const text = value.replace(/^ +| +$/g, "");
  if (text.length > MAX_URL) return { ok: false, long: true };
  if (FORBIDDEN_LINK_CHARS.test(text)) return { ok: false };
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "https:") return { ok: false };
    if (parsed.href.length > MAX_URL) return { ok: false, long: true };
    if (FORBIDDEN_LINK_CHARS.test(parsed.href)) return { ok: false };
    return { ok: true, url: parsed.href };
  } catch {
    return { ok: false };
  }
}

/**
 * Validates one shelf form at the trust boundary. A blank id means a new entry. Text is
 * flattened and bounded, the link must parse as an https URL and is stored as its href, dates
 * must be real and ordered, the position is a plain integer from 0 to MAX_POSITION, and Hidden
 * is the checkbox value or absent. Every rule is at least as strict as the database check.
 */
export function parseMedia(input: MediaInput): ParseResult {
  if (input.hidden !== null && input.hidden !== undefined && input.hidden !== "on") {
    return { ok: false, reason: "the Hidden value is not recognised", status: 400 };
  }
  const blankId = input.id === undefined || input.id === null || input.id === "";
  if (!blankId && !(typeof input.id === "string" && ID_PATTERN.test(input.id))) {
    return { ok: false, reason: "unknown entry" };
  }
  const id = blankId ? null : Number(input.id);
  const version = typeof input.version === "string" ? input.version : null;
  if (id !== null && (version === null || !VERSION_PATTERN.test(version))) {
    return { ok: false, reason: "the form has no valid version, reload the page", status: 400 };
  }
  const fields = parseFields(input);
  if (!fields.ok) return { ok: false, reason: fields.problems[0]?.reason as string };
  return {
    ok: true,
    value: {
      id,
      ...fields.value,
      hidden: input.hidden === "on",
      version: id === null ? null : version,
    },
  };
}

type Fields = Omit<ParsedMedia, "id" | "version" | "hidden">;

/**
 * The rules for the text of one entry, each broken one named by its field, in form order.
 */
function parseFields(
  input: Omit<MediaInput, "id" | "hidden" | "version">,
): { ok: true; value: Fields } | { ok: false; problems: Problem[] } {
  const problems: Problem[] = [];
  const report = (path: string, reason: string) => problems.push({ path, reason });
  const kind = input.kind;
  if (typeof kind !== "string" || !(SHELF_KINDS as readonly string[]).includes(kind)) {
    report("kind", "kind must be book, film or game");
  }
  const flat = (path: string, word: string, value: unknown, max: number): string | null => {
    const text = cleanText(value, Number.POSITIVE_INFINITY);
    if (text !== null && text.length > max) {
      report(path, `the ${word} can be at most ${max} characters`);
    }
    return text;
  };
  const title = flat("title", "title", input.title, MAX_TITLE);
  if (title === null) report("title", "a title is required");
  const creator = flat("creator", "maker", input.creator, MAX_CREATOR);
  const note = flat("note", "note", input.note, MAX_NOTE);
  const position =
    typeof input.position === "string" && POSITION_PATTERN.test(input.position)
      ? Number(input.position)
      : Number.NaN;
  if (!(position >= 0 && position <= MAX_POSITION)) {
    report("position", `position must be 0 to ${MAX_POSITION}`);
  }
  const url = httpsUrl(input.url);
  if (!url.ok) {
    const tooLong = `the link can be at most ${MAX_URL} characters`;
    report("url", url.long ? tooLong : "the link must be a https URL");
  }
  const started = validDate(input.startedOn);
  const finished = validDate(input.finishedOn);
  if (!started.ok) report("startedOn", "dates must be YYYY-MM-DD");
  if (!finished.ok) report("finishedOn", "dates must be YYYY-MM-DD");
  if (started.ok && finished.ok && started.date !== null && finished.date !== null) {
    if (finished.date < started.date) {
      report("finishedOn", "the finish date cannot precede the start date");
    }
  }
  if (problems.length > 0 || title === null || !url.ok || !started.ok || !finished.ok) {
    return { ok: false, problems };
  }
  return {
    ok: true,
    value: {
      kind: kind as ShelfKind,
      title,
      creator,
      url: url.url,
      note,
      startedOn: started.date,
      finishedOn: finished.date,
      position,
    },
  };
}

export type ShelfRequest =
  | { op: "save"; id: number | null; fields: Fields & { hidden: boolean } }
  | { op: "remove"; id: number }
  | { op: "move"; id: number; other: number; where: "before" | "after" };

const UNREADABLE = "The changes could not be read. Reload the page and try again.";
const entryId = (value: unknown): number | null =>
  typeof value === "string" && ID_PATTERN.test(value) ? Number(value) : null;
const sentence = (reason: string) => `${reason.charAt(0).toUpperCase()}${reason.slice(1)}.`;

/**
 * What the drawer sends: one entry to store, one to remove, or one to move beside another.
 */
export function parseShelfRequest(value: unknown): Parsed<ShelfRequest> {
  const refused = { ok: false as const, problems: [{ path: "", reason: UNREADABLE }] };
  if (typeof value !== "object" || value === null || Array.isArray(value)) return refused;
  const sent = value as Record<keyof MediaInput | "op" | "other" | "where", unknown>;
  const id = entryId(sent.id);
  if (sent.op === "remove") return id ? { ok: true, data: { op: "remove", id } } : refused;
  if (sent.op === "move") {
    const other = entryId(sent.other);
    const { where } = sent;
    if (!id || !other || id === other || (where !== "before" && where !== "after")) return refused;
    return { ok: true, data: { op: "move", id, other, where } };
  }
  if (sent.op !== "save" || (sent.id !== null && !id)) return refused;
  const fields = parseFields(sent);
  const problems = fields.ok ? [] : fields.problems;
  if (typeof sent.hidden !== "boolean") {
    problems.push({ path: "hidden", reason: "choose whether visitors may see it" });
  }
  if (!fields.ok || problems.length > 0) {
    return {
      ok: false,
      problems: problems.map(({ path, reason }) => ({
        path,
        reason: sentence(reason.replace(/^position/, "order")),
      })),
    };
  }
  const hidden = sent.hidden as boolean;
  return { ok: true, data: { op: "save", id, fields: { ...fields.value, hidden } } };
}

type Ordered = { id: number; position: number; startedOn: string | null };

/**
 * Which of two entries with one position the public shelf shows first.
 */
const ahead = (a: Ordered, b: Ordered) =>
  a.startedOn === b.startedOn ? a.id > b.id : (a.startedOn ?? "") > (b.startedOn ?? "");

/**
 * The new positions that put entry `id` just before or after `other`, for as few entries as can
 * be, preferring the moved one. `rows` are in the order visitors see them.
 */
export function reorder(
  rows: readonly Ordered[],
  id: number,
  other: number,
  where: "before" | "after",
): Map<number, number> {
  assert(id !== other, "an entry cannot move beside itself");
  const moved = rows.find((row) => row.id === id);
  const order = rows.filter((row) => row.id !== id);
  const beside = order.findIndex((row) => row.id === other);
  assert(moved !== undefined && beside >= 0, "the entry is not in the list");
  order.splice(where === "before" ? beside : beside + 1, 0, moved);

  let ties = 0;
  const placed = order.map((row, at) => {
    const previous = order[at - 1];
    if (previous && !ahead(previous, row)) ties += 1;
    return { row, ties, level: row.position - ties };
  });
  const top = MAX_POSITION - ties;
  assert(top >= 0, "there are more entries than positions");

  const chains: { score: number; from: number }[] = [];
  let last = -1;
  placed.forEach(({ row, level }, at) => {
    if (level < 0 || level > top) {
      chains.push({ score: 0, from: -1 });
      return;
    }
    let from = -1;
    for (let before = 0; before < at; before += 1) {
      const chain = chains[before] as { score: number };
      const fits = chain.score > 0 && (placed[before] as { level: number }).level <= level;
      if (fits && chain.score > (chains[from]?.score ?? 0)) from = before;
    }
    const weight = row === moved ? order.length : order.length + 1;
    const score = weight + (chains[from]?.score ?? 0);
    chains.push({ score, from });
    if (score > (chains[last]?.score ?? 0)) last = at;
  });

  const kept = new Set<number>();
  for (let at = last; at >= 0; at = chains[at]?.from ?? -1) kept.add(at);
  let level = placed[Math.min(...kept)]?.level ?? 0;
  const changes = new Map<number, number>();
  placed.forEach((each, at) => {
    if (kept.has(at)) level = each.level;
    const position = level + each.ties;
    if (position !== each.row.position) changes.set(each.row.id, position);
  });
  return changes;
}

const FIELD_WORDS: Readonly<Record<string, string>> = {
  kind: "Kind",
  title: "Title",
  creator: "Maker",
  url: "Link",
  note: "Note",
  startedOn: "Started",
  finishedOn: "Finished",
  order: "Order",
};

type Where = Pick<ShelfItem, "state" | "reason">;

/**
 * Where each entry stands against the live site. An entry that cannot be told is "unknown",
 * never "live".
 */
async function shelfStates(connection: Connection): Promise<(id: string) => Where> {
  try {
    const { snapshots, problems } = await readWorking(connection);
    const rows = await connection.sql<{ id: string; data: object; hash: string }[]>`
      select item_id as id, data, hash from public_items where kind = 'shelf'`;
    const unread = new Set<string>();
    const live = rows.flatMap(({ id, data, hash }) => {
      try {
        return [toLive("shelf", id, data, hash)];
      } catch {
        unread.add(id);
        return [];
      }
    });
    const stateOf = itemStates("shelf", snapshots, live, problems);
    return (id) => {
      if (unread.has(id)) return { state: "unknown" };
      const state = stateOf(id);
      if (state !== "unreadable") return { state };
      const reason = problems
        .filter((problem) => problem.kind === "shelf" && problem.id === id)
        .map((problem) => `${FIELD_WORDS[problem.path] ?? problem.path} ${problem.reason}`)
        .join(". ");
      return { state, reason };
    };
  } catch (error) {
    console.error("the shelf states could not be read", error instanceof Error && error.name);
    return () => ({ state: "unknown" });
  }
}

/**
 * The working shelf in the order visitors see it, each entry with its true state.
 */
export function readShelf(database: Database = withDatabase): Promise<ShelfData> {
  return database(async (connection) => {
    assert(connection.role === "owner_admin", "the shelf must be read as owner_admin");
    const rows = await listMedia(connection);
    const where = await shelfStates(connection);
    const entries = rows.map(({ id, version, hidden, position, ...row }): ShelfItem => {
      const fields = {
        kind: row.kind,
        title: row.title,
        creator: row.creator ?? "",
        url: row.url ?? "",
        note: row.note ?? "",
        startedOn: row.startedOn ?? "",
        finishedOn: row.finishedOn ?? "",
        position: String(position),
        hidden,
      };
      return { id: String(id), version, fields, ...where(String(id)) };
    });
    return { entries };
  });
}

type Stored = { id: string };

const audit = (
  tx: Tx,
  action: string,
  id: number,
  detail: Record<string, string | number | boolean>,
) =>
  tx`insert into audit_events (action, subject_type, subject_id, detail)
    values (${action}, 'media', ${String(id)}, ${JSON.stringify(detail)}::text::jsonb)`;

async function versionOf(tx: Tx, id: number): Promise<string | undefined> {
  const [row] = await tx<{ version: string }[]>`
    select updated_at::text as version from media_entries where id = ${id}`;
  return row?.version;
}

const UNVERSIONED: SaveOutcome<Stored> = {
  status: "invalid",
  problems: [{ path: "", reason: "This page is out of date. Reload it and try again." }],
};

async function move(
  tx: Tx,
  { id, other, where }: Extract<ShelfRequest, { op: "move" }>,
): Promise<SaveOutcome<Stored>> {
  const rows = await tx<{ id: string; position: number; startedOn: string | null }[]>`
    select id::text as id, position, started_on::text as "startedOn" from media_entries m
    order by m.position, m.started_on desc nulls last, m.id desc
    for update`;
  const order = rows.map((row) => ({ ...row, id: Number(row.id) }));
  const known = new Set(order.map((row) => row.id));
  if (!known.has(id) || !known.has(other)) return { status: "not_found" };
  const changes = reorder(order, id, other, where);
  for (const [entry, position] of changes) {
    await tx`update media_entries set position = ${position} where id = ${entry}`;
  }
  if (changes.size > 0) await audit(tx, "media.move", id, { changed: changes.size });
  const version = (await versionOf(tx, id)) as string;
  return { status: "saved", version, value: { id: String(id) } };
}

async function store(
  tx: Tx,
  request: ShelfRequest,
  version: string | null,
): Promise<SaveOutcome<Stored>> {
  if (request.op === "move") return move(tx, request);
  const seen = version !== null && VERSION_PATTERN.test(version) ? version : null;
  if (request.op === "remove") {
    if (seen === null) return UNVERSIONED;
    const gone = await tx`delete from media_entries
      where id = ${request.id} and updated_at = ${seen}::timestamptz`;
    const current = gone.count === 0 ? await versionOf(tx, request.id) : undefined;
    if (current !== undefined) return { status: "conflict", version: current };
    if (gone.count > 0) await audit(tx, "media.remove", request.id, {});
    return { status: "saved", version: "removed", value: { id: String(request.id) } };
  }
  const v = request.fields;
  if (request.id !== null && seen === null) return UNVERSIONED;
  const [written] =
    request.id === null
      ? await tx<{ id: string; version: string }[]>`insert into media_entries
          (kind, title, creator, url, note, started_on, finished_on, position, private)
          values (${v.kind}, ${v.title}, ${v.creator}, ${v.url}, ${v.note}, ${v.startedOn},
            ${v.finishedOn}, ${v.position}, ${v.hidden})
          returning id::text as id, updated_at::text as version`
      : await tx<{ id: string; version: string }[]>`update media_entries
          set kind = ${v.kind}, title = ${v.title}, creator = ${v.creator}, url = ${v.url},
            note = ${v.note}, started_on = ${v.startedOn}, finished_on = ${v.finishedOn},
            position = ${v.position}, private = ${v.hidden}
          where id = ${request.id} and updated_at = ${seen}::timestamptz
          returning id::text as id, updated_at::text as version`;
  if (!written) {
    const current = await versionOf(tx, request.id as number);
    return current === undefined
      ? { status: "not_found" }
      : { status: "conflict", version: current };
  }
  await audit(tx, "media.save", Number(written.id), {
    kind: v.kind,
    position: v.position,
    hidden: v.hidden,
  });
  return { status: "saved", version: written.version, value: { id: written.id } };
}

/**
 * The shelf's save handler. A saved answer also carries the whole shelf as it is now, read after
 * the commit, so every state on the screen is true without a reload.
 */
export function shelfRoute(deps: ActionDeps = {}): (request: Request) => Promise<Response> {
  const run = action<ShelfRequest, Stored>({ parse: parseShelfRequest, save: store }, deps);
  return async (request) => {
    const response = await run(request);
    const answer = (await response.json()) as SaveAnswer<Stored>;
    const { status } = response;
    if (answer.status !== "saved") return Response.json(answer, { status });
    const shelf = await readShelf(deps.database).catch(() => null);
    return Response.json({ ...answer, value: { ...answer.value, shelf } }, { status });
  };
}

/** Every media entry, public or not, in site order, for the shelf screen. */
export async function listMedia(connection: Connection): Promise<MediaRow[]> {
  assert(connection.role === "owner_admin", "the media log must be read as owner_admin");
  const rows = await connection.sql<
    {
      id: string;
      kind: ShelfKind;
      title: string;
      creator: string | null;
      url: string | null;
      note: string | null;
      started_on: string | null;
      finished_on: string | null;
      position: number;
      private: boolean;
      version: string;
    }[]
  >`select m.id::text as id, m.kind, m.title, m.creator, m.url, m.note,
      m.started_on::text as started_on, m.finished_on::text as finished_on, m.position,
      m.private, m.updated_at::text as version
    from media_entries m order by m.position, m.started_on desc nulls last, m.id desc`;
  return rows.map((row) => ({
    id: Number(row.id),
    kind: row.kind,
    title: row.title,
    creator: row.creator,
    url: row.url,
    note: row.note,
    startedOn: row.started_on,
    finishedOn: row.finished_on,
    position: row.position,
    hidden: row.private,
    version: row.version,
  }));
}

/** The entries the public site shows, read through `public_media`, for essay snapshots. */
export async function listPublicMedia(connection: Connection): Promise<ShelfEntry[]> {
  assert(connection.role === "owner_admin", "the media log must be read as owner_admin");
  const rows = await connection.sql<
    {
      id: string;
      kind: ShelfKind;
      title: string;
      creator: string | null;
      url: string | null;
      note: string | null;
      started_on: string | null;
      finished_on: string | null;
      position: number;
    }[]
  >`select m.id::text as id, m.kind, m.title, m.creator, m.url, m.note,
      m.started_on::text as started_on, m.finished_on::text as finished_on, m.position
    from public_media m order by m.position, m.started_on desc nulls last, m.id desc`;
  return rows.map((row) => ({
    id: Number(row.id),
    kind: row.kind,
    title: row.title,
    creator: row.creator,
    url: row.url,
    note: row.note,
    startedOn: row.started_on,
    finishedOn: row.finished_on,
    position: row.position,
  }));
}

/**
 * Adds or edits one entry. A new entry is always stored hidden, whatever the form says, so
 * nothing is public until the owner edits it and clears Hidden. An edit applies only to the
 * version the form was shown with; a newer row gives a 409 and changes nothing. The change and
 * its audit event are written together.
 */
export async function saveMedia(connection: Connection, input: MediaInput): Promise<SaveResult> {
  assert(connection.role === "owner_admin", "the media log must be written as owner_admin");
  const parsed = parseMedia(input);
  if (!parsed.ok) return parsed;
  const v = parsed.value;
  return connection.sql.begin(async (tx) => {
    let id = v.id;
    if (id === null) {
      const rows = await tx<{ id: string }[]>`insert into media_entries
        (kind, title, creator, url, note, started_on, finished_on, position, private)
        values (${v.kind}, ${v.title}, ${v.creator}, ${v.url}, ${v.note}, ${v.startedOn},
          ${v.finishedOn}, ${v.position}, true) returning id::text as id`;
      id = Number(rows[0]?.id);
    } else {
      const changed = await tx`update media_entries set kind = ${v.kind}, title = ${v.title},
        creator = ${v.creator}, url = ${v.url}, note = ${v.note}, started_on = ${v.startedOn},
        finished_on = ${v.finishedOn}, position = ${v.position}, private = ${v.hidden}
        where id = ${id} and updated_at = ${v.version as string}::timestamptz`;
      if (changed.count !== 1) {
        const known = await tx`select 1 from media_entries where id = ${id}`;
        return known.count === 0
          ? { ok: false as const, reason: "unknown entry" }
          : {
              ok: false as const,
              reason:
                "this entry changed since the page was shown, reload and apply your edit again",
              status: 409 as const,
            };
      }
    }
    await tx`insert into audit_events (action, subject_type, subject_id, detail)
      values ('media.save', 'media', ${String(id)},
        ${JSON.stringify({ kind: v.kind, position: v.position, hidden: v.id === null || v.hidden })}::jsonb)`;
    return { ok: true as const };
  });
}

/**
 * Copies the current shelf into the session of the extra YAML. With nothing current there is
 * nothing to copy, so the result is a refusal and the existing session is left untouched.
 */
export function snapshotExtra(
  extra: string,
  entries: readonly ShelfEntry[],
): { ok: true; extra: string } | { ok: false; reason: string } {
  const snapshot = snapshotShelf(entries);
  if (Object.keys(snapshot).length === 0) {
    return { ok: false, reason: "nothing is current on the shelf, the session is unchanged" };
  }
  return { ok: true, extra: appendShelfSnapshot(extra, snapshot) };
}
