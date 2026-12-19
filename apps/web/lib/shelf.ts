import assert from "node:assert/strict";
import { connect, type Env } from "@myblog/db/client";
import { SHELF_KINDS, type ShelfEntry } from "@myblog/ui/lib/shelf";
import { httpsOnly } from "./data";

type ViewRow = {
  id: string | number;
  kind: string;
  title: string;
  creator: string | null;
  url: string | null;
  note: string | null;
  started_on: string | null;
  finished_on: string | null;
  position: number;
};

const MAX_POSITION = 9999;

/** Turns one `public_media` row into an entry, dropping a link that is not https. */
export function toEntry(row: ViewRow): ShelfEntry {
  assert((SHELF_KINDS as readonly string[]).includes(row.kind), `bad media kind ${row.kind}`);
  assert(
    Number.isInteger(row.position) && row.position >= 0 && row.position <= MAX_POSITION,
    `bad media position ${row.position}`,
  );
  return {
    id: Number(row.id),
    kind: row.kind as ShelfEntry["kind"],
    title: row.title,
    creator: row.creator,
    url: httpsOnly(row.url),
    note: row.note,
    startedOn: row.started_on,
    finishedOn: row.finished_on,
    position: row.position,
  };
}

async function fromView(env: Env): Promise<ShelfEntry[]> {
  const { sql, close } = connect("web_reader", env);
  try {
    const rows = await sql<ViewRow[]>`
      select m.id::text as id, m.kind, m.title, m.creator, m.url, m.note,
             m.started_on::text as started_on, m.finished_on::text as finished_on, m.position
      from public.public_media m
      order by m.position, m.started_on desc nulls last, m.id desc`;
    return rows.map(toEntry);
  } finally {
    await close();
  }
}

/** Mirrors the `public_media` view for the synthetic fixtures: a private entry never appears. */
async function fromFixtures(env: Env): Promise<ShelfEntry[]> {
  assert.notEqual(env.VERCEL_ENV, "production", "fixtures must not be used in a production build");
  const { mediaRows } = await import("../../../fixtures/media");
  return mediaRows
    .filter((row) => !row.private)
    .map((row) =>
      toEntry({
        id: row.id,
        kind: row.kind,
        title: row.title,
        creator: row.creator,
        url: row.url,
        note: row.note,
        started_on: row.startedOn,
        finished_on: row.finishedOn,
        position: row.position,
      }),
    )
    .sort(
      (a, b) =>
        a.position - b.position ||
        (b.startedOn ?? "").localeCompare(a.startedOn ?? "") ||
        b.id - a.id,
    );
}

/**
 * Reads the public media log at build time through `public_media` as `web_reader`.
 * `MYBLOG_CONTENT=fixtures`, or no database URL outside a production build, uses
 * `fixtures/media.ts`; a production build without `DATABASE_URL_WEB_READER` throws.
 */
export async function loadShelf(env: Env = process.env): Promise<ShelfEntry[]> {
  const source = env.MYBLOG_CONTENT;
  if (source !== undefined && source !== "" && source !== "fixtures") {
    throw new Error(`MYBLOG_CONTENT must be "fixtures" or unset, not ${source}`);
  }
  const url = env.DATABASE_URL_WEB_READER ?? "";
  if (source === "fixtures") return fromFixtures(env);
  if (url === "") {
    if (env.VERCEL_ENV === "production") {
      throw new Error("DATABASE_URL_WEB_READER is required in a production build");
    }
    return fromFixtures(env);
  }
  return fromView(env);
}
