import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Connection } from "@myblog/db/client";
import { mediaPath } from "@myblog/site/pages/site";
import type { Problem, SaveAnswer } from "@myblog/ui/admin/useSave";
import { type ActionDeps, action, type Parsed, type SaveOutcome, type Tx } from "./action.ts";
import { type Database, withDatabase } from "./database.ts";
import { LIMITS, type Processed, processPicture, type Variant } from "./picture.ts";

const READ_TIMEOUT_MS = 30_000;
const MAX_NAME = 200;
const MAX_TEXT = 500;
const NAME_HEADER = "x-picture-name";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MEDIA_FILE = /^\/media\/([0-9a-f]{64})-([1-9][0-9]{0,4})\.[a-z]+$/;
const SERVED = ["image/webp", "image/png", "image/jpeg"];

export type PictureDeps = ActionDeps & {
  prepare?: (bytes: Buffer) => Promise<Processed>;
  readTimeoutMs?: number;
};

export type PictureUse = {
  readonly kind: "essay" | "unfinished note" | "page" | "profile";
  readonly title: string;
  readonly place: "body" | "social image";
};

export type Picture = {
  readonly id: string;
  readonly version: string;
  readonly name: string;
  readonly alt: string;
  readonly caption: string | null;
  readonly missingAlt: boolean;
  readonly width: number;
  readonly height: number;
  readonly variants: readonly { width: number; height: number; src: string }[];
  readonly uses: readonly PictureUse[];
  readonly live: boolean;
};

export type Uploaded = { id: string; name: string; duplicate: boolean; note?: string };
export type Changed = { id: string; leavesLive?: boolean; note?: string };

type Refusal = { readonly code: number; readonly reason: string };

const NOT_WHOLE = {
  code: 400,
  reason: "The picture did not arrive whole. Send it again.",
} as const;
const TOO_LARGE = {
  code: 413,
  reason: "This file is over 25 MB. Make it smaller and send it again.",
} as const;
const TOO_SLOW = {
  code: 408,
  reason: "The picture took too long to arrive. Send it again.",
} as const;

const lockLibrary = (tx: Tx) =>
  tx`select pg_advisory_xact_lock(hashtextextended('admin.pictures', 0))`;

const audit = (tx: Tx, verb: "add" | "edit" | "remove", id: string) =>
  tx`insert into audit_events (action, subject_type, subject_id)
    values (${`picture.${verb}`}, 'picture', ${id})`;

async function receive(request: Request, timeout: number): Promise<Buffer | Refusal> {
  const declared = request.headers.get("content-length");
  if (declared !== null && !/^\d{1,12}$/.test(declared)) return NOT_WHOLE;
  if (Number(declared) > LIMITS.receivedBytes) return TOO_LARGE;
  if (request.body === null) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const late = Promise.withResolvers<"late">();
  const timer = setTimeout(() => late.resolve("late"), timeout);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), late.promise]);
      if (next === "late") return TOO_SLOW;
      if (next.done) break;
      size += next.value.byteLength;
      if (size > LIMITS.receivedBytes) return TOO_LARGE;
      chunks.push(next.value);
    }
  } catch {
    return NOT_WHOLE;
  } finally {
    clearTimeout(timer);
    reader.cancel().catch(() => {});
  }
  if (declared !== null && Number(declared) !== size) return NOT_WHOLE;
  return Buffer.concat(chunks);
}

const held = globalThis as { myblogPictureTurn?: Promise<unknown> };

/** One picture is received and worked on at a time in this process. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = (held.myblogPictureTurn ?? Promise.resolve()).then(work);
  held.myblogPictureTurn = mine.catch(() => {});
  return mine;
}

const printable = (text: string) =>
  text
    .normalize("NFC")
    .toWellFormed()
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();

function nameFrom(header: string | null): string {
  let sent = "";
  try {
    sent = decodeURIComponent((header ?? "").slice(0, 3000));
  } catch {}
  const file = sent.split(/[/\\]/).at(-1) ?? "";
  let name = "";
  for (const letter of printable(file.replace(/\.[A-Za-z0-9]{1,5}$/, ""))) {
    if (name.length + letter.length > MAX_NAME) break;
    name += letter;
  }
  return name.trim() || "Picture";
}

async function store(
  connection: Connection,
  name: string,
  variants: readonly Variant[],
): Promise<SaveOutcome<Uploaded>> {
  assert(variants.length > 0, "a picture has at least one size");
  const sizes = Object.fromEntries(variants.map((variant) => [variant.width, variant.hash]));
  return connection.sql.begin(async (tx): Promise<SaveOutcome<Uploaded>> => {
    await lockLibrary(tx);
    const [there] = await tx<{ id: string; name: string; version: string }[]>`
      select m.id::text as id, m.name, m.updated_at::text as version from media_assets m
      where (select jsonb_object_agg(v.width, v.blob_hash) from media_variants v
        where v.asset_id = m.id) = ${JSON.stringify(sizes)}::text::jsonb
      order by m.created_at, m.id limit 1`;
    if (there) {
      const note = `This picture is already in the library as ${there.name}.`;
      const value = { id: there.id, name: there.name, duplicate: true, note };
      return { status: "saved", version: there.version, value };
    }
    const [made] = await tx<{ id: string; version: string }[]>`
      insert into media_assets (name) values (${name})
      returning id::text as id, updated_at::text as version`;
    assert(made, "an insert returns its row");
    for (const { width, height, hash, bytes } of variants) {
      await tx`insert into blobs (hash, mime, bytes) values (${hash}, 'image/webp', ${bytes})
        on conflict (hash) do nothing`;
      await tx`insert into media_variants (asset_id, width, height, blob_hash)
        values (${made.id}, ${width}, ${height}, ${hash})`;
    }
    await audit(tx, "add", made.id);
    const value = { id: made.id, name, duplicate: false };
    return { status: "saved", version: made.version, value };
  }) as Promise<SaveOutcome<Uploaded>>;
}

const reply = (answer: SaveAnswer<Uploaded>, code: number) =>
  Response.json(answer, { status: code });
const refuse = ({ code, reason }: Refusal) =>
  reply({ status: "invalid", problems: [{ path: "", reason }] }, code);

/** The POST handler that takes the raw bytes of one picture, its name in a header. */
export function uploadRoute({
  database = withDatabase,
  log = console.error,
  prepare = processPicture,
  readTimeoutMs = READ_TIMEOUT_MS,
}: PictureDeps = {}): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.headers.get("content-type") !== "application/octet-stream") {
      return refuse({ code: 415, reason: "Send one picture file. Reload the page and try again." });
    }
    try {
      return await inTurn(async () => {
        const received = await receive(request, readTimeoutMs);
        if (!Buffer.isBuffer(received)) return refuse(received);
        if (request.signal.aborted) return refuse(NOT_WHOLE);
        const processed = await prepare(received);
        if (!processed.ok) return refuse({ code: 422, reason: processed.reason });
        const name = nameFrom(request.headers.get(NAME_HEADER));
        const answer = await database((c) => store(c, name, processed.variants));
        return reply(answer, 200);
      });
    } catch (error) {
      const id = randomUUID();
      const { name, code } = error as { name?: string; code?: string };
      log(`admin picture upload failed (${id})`, { name, code });
      return reply({ status: "unexpected", id }, 500);
    }
  };
}

async function usesOf(tx: Tx, id: string | null): Promise<(PictureUse & { asset: string })[]> {
  const images = `strict $.** ? (@.type == "image" && exists(@.assetId)).assetId`;
  return tx<(PictureUse & { asset: string })[]>`
    with uses (kind, title, place, asset) as (
      select 'essay', coalesce(nullif(a.title, ''), a.slug), 'body', x #>> '{}'
        from articles a, jsonb_path_query(a.body, ${images}::text::jsonpath) x
      union select 'essay', coalesce(nullif(title, ''), slug), 'social image', social_asset_id::text
        from articles where social_asset_id is not null
      union select 'unfinished note', coalesce(nullif(n.title, ''), n.slug), 'body', x #>> '{}'
        from notes_unfinished n, jsonb_path_query(n.body, ${images}::text::jsonpath) x
      union select 'page', p.title, 'body', x #>> '{}'
        from pages p, jsonb_path_query(p.body, ${images}::text::jsonpath) x
      union select 'profile', p.name, 'body', x #>> '{}'
        from profile p, jsonb_path_query(p.body, ${images}::text::jsonpath) x
    )
    select kind, title, place, asset from uses
    where ${id}::text is null or asset = ${id}
    order by kind, title, place`;
}

/** Every picture of the library, newest first, with where the working copy and the site use it. */
export function listPictures(database: Database = withDatabase): Promise<Picture[]> {
  return database(async ({ sql }) =>
    sql.begin("isolation level repeatable read read only", async (tx) => {
      const rows = await tx<
        {
          id: string;
          version: string;
          name: string;
          alt: string;
          caption: string | null;
          variants: { width: number; height: number; hash: string; mime: string }[] | null;
          live: boolean;
        }[]
      >`
        select m.id::text as id, m.updated_at::text as version, m.name, m.alt, m.caption,
          (select jsonb_agg(jsonb_build_object('width', v.width, 'height', v.height,
              'hash', v.blob_hash, 'mime', b.mime) order by v.width)
            from media_variants v join blobs b on b.hash = v.blob_hash
            where v.asset_id = m.id) as variants,
          exists (select from live_items l
            where l.kind = 'asset' and l.item_id = m.id::text) as live
        from media_assets m
        order by m.created_at desc, m.id`;
      const uses = await usesOf(tx as unknown as Tx, null);
      return rows.map(({ variants, ...row }) => {
        const sizes = (variants ?? []).map(({ width, height, hash, mime }) => ({
          width,
          height,
          src: mediaPath(hash, width, mime),
        }));
        return {
          ...row,
          missingAlt: row.alt.trim() === "",
          width: sizes.at(-1)?.width ?? 0,
          height: sizes.at(-1)?.height ?? 0,
          variants: sizes,
          uses: uses
            .filter((use) => use.asset === row.id)
            .map(({ kind, title, place }) => ({ kind, title, place })),
        };
      });
    }),
  ) as Promise<Picture[]>;
}

/** The GET handler that lets a screen read the library again after it has changed. */
export function listRoute({ database = withDatabase, log = console.error }: ActionDeps = {}) {
  return async (): Promise<Response> => {
    const headers = { "Cache-Control": "no-store" };
    try {
      return Response.json({ pictures: await listPictures(database) }, { headers });
    } catch (error) {
      const { name, code } = error as { name?: string; code?: string };
      log("admin pictures could not be read", { name, code });
      return new Response("Unavailable", { status: 500, headers });
    }
  };
}

type Change =
  | { readonly op: "remove"; readonly id: string }
  | {
      readonly op: "edit";
      readonly id: string;
      readonly name: string;
      readonly alt: string;
      readonly caption: string | null;
    };

function parseChange(value: unknown): Parsed<Change> {
  const sent = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const problems: Problem[] = [];
  const problem = (path: string, reason: string) => problems.push({ path, reason });
  const { op, id } = sent;
  if (op !== "edit" && op !== "remove") problem("op", "Reload the page and try again.");
  if (typeof id !== "string" || !UUID.test(id)) problem("id", "Reload the page and try again.");
  if (op !== "edit") {
    return problems.length > 0
      ? { ok: false, problems }
      : { ok: true, data: { op: "remove", id: id as string } };
  }
  const text = (path: "alt" | "caption") => {
    const given = typeof sent[path] === "string" ? (sent[path] as string).trim() : null;
    const fits =
      given !== null &&
      given.length <= MAX_TEXT &&
      given.isWellFormed() &&
      !/\p{Cc}/u.test(given.replace(/[\n\r\t]/g, ""));
    if (!fits) problem(path, `Use plain text of at most ${MAX_TEXT} characters.`);
    return given ?? "";
  };
  const name = typeof sent.name === "string" ? printable(sent.name) : "";
  if (name === "" || name.length > MAX_NAME) {
    problem("name", `Give it a name of at most ${MAX_NAME} characters.`);
  }
  const alt = text("alt");
  const caption = text("caption") || null;
  return problems.length > 0
    ? { ok: false, problems }
    : { ok: true, data: { op, id: id as string, name, alt, caption } };
}

async function removePicture(tx: Tx, id: string): Promise<SaveOutcome<Changed>> {
  const uses = await usesOf(tx, id);
  if (uses.length > 0) {
    const problems = uses.map(({ kind, title, place }) => ({
      path: "",
      reason: `Still used in the ${kind} "${title}" (${place}). Take it out there first.`,
    }));
    return { status: "invalid", problems };
  }
  const hashes = (
    await tx<{ hash: string }[]>`
      select distinct blob_hash as hash from media_variants where asset_id = ${id}`
  ).map((row) => row.hash);
  const [shown] = await tx<{ live: boolean }[]>`
    select exists (select from live_items where kind = 'asset' and item_id = ${id}) as live`;
  await tx`delete from media_assets where id = ${id}`;
  await tx`select hash from blobs where hash = any (${hashes}) order by hash for update`;
  await tx`delete from blobs b where b.hash = any (${hashes})
    and not exists (select from media_variants v where v.blob_hash = b.hash)
    and not exists (select from snapshots s where b.hash = any (s.blobs))`;
  await audit(tx, "remove", id);
  const leavesLive = shown?.live === true;
  const note = leavesLive
    ? "Removed. The live site still shows it, and it leaves the site at the next Make it live."
    : "Removed.";
  return { status: "saved", version: "removed", value: { id, leavesLive, note } };
}

async function save(tx: Tx, change: Change, version: string | null): Promise<SaveOutcome<Changed>> {
  if (version === null) {
    const reason = "This page is out of date. Reload it and try again.";
    return { status: "invalid", problems: [{ path: "", reason }] };
  }
  await lockLibrary(tx);
  if (change.op === "remove") {
    await tx`lock table articles, notes_unfinished, pages, profile in share mode`;
  }
  const [row] = await tx<{ version: string }[]>`
    select updated_at::text as version from media_assets where id = ${change.id} for update`;
  if (!row) return { status: "not_found" };
  if (row.version !== version) return { status: "conflict", version: row.version };
  if (change.op === "remove") return removePicture(tx, change.id);
  const [written] = await tx<{ version: string }[]>`
    update media_assets set name = ${change.name}, alt = ${change.alt}, caption = ${change.caption}
    where id = ${change.id} returning updated_at::text as version`;
  assert(written, "a locked row is updated");
  await audit(tx, "edit", change.id);
  return { status: "saved", version: written.version, value: { id: change.id } };
}

/** The POST handler that renames, describes or removes one picture. */
export const pictureRoute = (deps: ActionDeps = {}) =>
  action<Change, Changed>({ parse: parseChange, save }, deps);

const missing = () => new Response("Not found", { status: 404 });

/** The GET handler behind the same addresses the site uses, for stored pictures only. */
export function mediaRoute({ database = withDatabase, log = console.error }: ActionDeps = {}) {
  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const [, hash, width] = MEDIA_FILE.exec(path) ?? [];
    if (hash === undefined || width === undefined) return missing();
    try {
      const [found] = await database(
        ({ sql }) => sql<{ mime: string; bytes: Uint8Array<ArrayBuffer> }[]>`
          select b.mime, b.bytes from media_variants v join blobs b on b.hash = v.blob_hash
          where v.blob_hash = ${hash} and v.width = ${Number(width)} and b.mime = any (${SERVED})
          union all
          select mime, bytes from public_blobs where hash = ${hash} and mime = any (${SERVED})
          limit 1`,
      );
      if (!found || mediaPath(hash, Number(width), found.mime) !== path) return missing();
      return new Response(found.bytes, {
        headers: {
          "Content-Type": found.mime,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        },
      });
    } catch (error) {
      const { name, code } = error as { name?: string; code?: string };
      log("admin picture could not be read", { name, code });
      return new Response("Unavailable", { status: 500 });
    }
  };
}
