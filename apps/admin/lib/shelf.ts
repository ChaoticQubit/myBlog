import assert from "node:assert/strict";
import type { Connection } from "@myblog/db/client";
import { SHELF_KINDS, type ShelfEntry, type ShelfKind } from "@myblog/ui/lib/shelf";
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
};

export type ParsedMedia = Omit<MediaRow, "id"> & { id: number | null };
export type ParseResult = { ok: true; value: ParsedMedia } | { ok: false; reason: string };
export type SaveResult = { ok: true } | { ok: false; reason: string };

function validDate(value: unknown): { ok: true; date: string | null } | { ok: false } {
  if (typeof value !== "string" || value.trim() === "") return { ok: true, date: null };
  const text = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return { ok: false };
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    return { ok: false };
  }
  return { ok: true, date: text };
}

function httpsUrl(value: unknown): { ok: true; url: string | null } | { ok: false } {
  if (typeof value !== "string" || value.trim() === "") return { ok: true, url: null };
  const text = value.trim();
  if (text.length > MAX_URL || /\s/.test(text)) return { ok: false };
  try {
    return new URL(text).protocol === "https:" ? { ok: true, url: text } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/**
 * Validates one shelf form at the trust boundary. A blank id means a new entry. Text is
 * flattened and bounded, the link must be https, dates must be real and ordered, and the
 * position is an integer from 0 to MAX_POSITION.
 */
export function parseMedia(input: MediaInput): ParseResult {
  const blankId = input.id === undefined || input.id === null || input.id === "";
  const id = blankId ? null : Number(input.id);
  if (id !== null && (!Number.isSafeInteger(id) || id < 1)) {
    return { ok: false, reason: "unknown entry" };
  }
  const kind = input.kind;
  if (typeof kind !== "string" || !(SHELF_KINDS as readonly string[]).includes(kind)) {
    return { ok: false, reason: "kind must be book, film or game" };
  }
  const title = cleanText(input.title, MAX_TITLE);
  if (title === null) return { ok: false, reason: "a title is required" };
  const position = typeof input.position === "string" ? Number(input.position) : Number.NaN;
  if (
    input.position === "" ||
    !Number.isInteger(position) ||
    position < 0 ||
    position > MAX_POSITION
  ) {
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
      hidden: input.hidden === "on" || input.hidden === "true",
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
    }[]
  >`select id::text as id, kind, title, creator, url, note, started_on::text as started_on,
      finished_on::text as finished_on, position, private
    from media_entries order by position, started_on desc nulls last, id`;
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
  >`select id::text as id, kind, title, creator, url, note, started_on::text as started_on,
      finished_on::text as finished_on, position
    from public_media order by position, started_on desc nulls last, id`;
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
 * nothing is public until the owner edits it and clears Hidden. The change and its audit
 * event are written together.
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
        where id = ${id}`;
      if (changed.count !== 1) return { ok: false as const, reason: "unknown entry" };
    }
    await tx`insert into audit_events (action, subject_type, subject_id, detail)
      values ('media.save', 'media', ${String(id)},
        ${JSON.stringify({ kind: v.kind, position: v.position, hidden: v.id === null || v.hidden })}::jsonb)`;
    return { ok: true as const };
  });
}
