import assert from "node:assert/strict";
import type { Connection } from "@myblog/db/client";
import { SHELF_KINDS, type ShelfEntry, type ShelfKind, snapshotShelf } from "@myblog/ui/lib/shelf";
import { appendShelfSnapshot } from "./essays.ts";
import { cleanText, MAX_POSITION } from "./github-sync.ts";

export const MAX_TITLE = 300;
export const MAX_CREATOR = 200;
export const MAX_NOTE = 1000;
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

function httpsUrl(value: unknown): { ok: true; url: string | null } | { ok: false } {
  if (typeof value !== "string" || value.trim() === "") return { ok: true, url: null };
  const text = value.replace(/^ +| +$/g, "");
  if (text.length > MAX_URL || FORBIDDEN_LINK_CHARS.test(text)) return { ok: false };
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "https:" || parsed.href.length > MAX_URL) return { ok: false };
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
  const kind = input.kind;
  if (typeof kind !== "string" || !(SHELF_KINDS as readonly string[]).includes(kind)) {
    return { ok: false, reason: "kind must be book, film or game" };
  }
  const title = cleanText(input.title, MAX_TITLE);
  if (title === null) return { ok: false, reason: "a title is required" };
  const position =
    typeof input.position === "string" && POSITION_PATTERN.test(input.position)
      ? Number(input.position)
      : Number.NaN;
  if (!(position >= 0 && position <= MAX_POSITION)) {
    return { ok: false, reason: `position must be 0 to ${MAX_POSITION}` };
  }
  const url = httpsUrl(input.url);
  if (!url.ok) return { ok: false, reason: "the link must be a https URL" };
  const started = validDate(input.startedOn);
  const finished = validDate(input.finishedOn);
  if (!started.ok || !finished.ok) return { ok: false, reason: "dates must be YYYY-MM-DD" };
  if (started.date !== null && finished.date !== null && finished.date < started.date) {
    return { ok: false, reason: "the finish date cannot precede the start date" };
  }
  return {
    ok: true,
    value: {
      id,
      kind: kind as ShelfKind,
      title,
      creator: cleanText(input.creator, MAX_CREATOR),
      url: url.url,
      note: cleanText(input.note, MAX_NOTE),
      startedOn: started.date,
      finishedOn: finished.date,
      position,
      hidden: input.hidden === "on",
      version: id === null ? null : version,
    },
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
