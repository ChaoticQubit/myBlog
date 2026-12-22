import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import type postgres from "postgres";
import { blobsOf, itemKey, type Live } from "./diff";
import { ITEM_KINDS } from "./kinds";
import { liveItems, type ReaderDb, toLive } from "./live";
import type { ReleaseId } from "./release";

export type SiteBlob = { readonly hash: string; readonly mime: string };
export type SiteData = {
  readonly release: ReleaseId | null;
  readonly items: readonly Live[];
  readonly blobs: readonly SiteBlob[];
};

export class SiteDataError extends Error {}

const VERSION = 1;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const digestOf = (content: unknown) =>
  createHash("sha256").update(JSON.stringify(content)).digest("hex");

/** The file's text. The same items and blobs give the same bytes, in whatever order they come. */
export function encodeSite({ release, items, blobs }: SiteData): string {
  const content = {
    release,
    items: [...items]
      .sort((a, b) => compare(itemKey(a), itemKey(b)))
      .map(({ kind, id, hash, data }) => ({ kind, id, hash, data })),
    blobs: [...blobs]
      .sort((a, b) => compare(a.hash, b.hash))
      .map(({ hash, mime }) => ({ hash, mime })),
  };
  return `${JSON.stringify({ version: VERSION, digest: digestOf(content), content })}\n`;
}

/**
 * What is live, as one moment in time only when the caller holds a repeatable read transaction.
 */
export async function readSiteData(sql: postgres.ISql): Promise<SiteData> {
  const [latest] = await sql<{ id: ReleaseId }[]>`select id from public_release`;
  return {
    release: latest?.id ?? null,
    items: await liveItems(sql),
    blobs: [...(await sql<SiteBlob[]>`select hash, mime from public_blobs`)],
  };
}

/**
 * Replaces the file whole or not at all.
 */
export async function writeWhole(path: string, content: string | Uint8Array): Promise<void> {
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, content, { flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * Writes what is live to the build data file, read as one moment in time. The file is replaced
 * whole or not at all. Before the first release it holds no release and no items.
 */
export async function writeSiteData(db: ReaderDb, path: string): Promise<void> {
  assert.ok(path !== "", "the site data path is empty");
  const data = await db.sql.begin("isolation level repeatable read read only", readSiteData);
  await writeWhole(path, encodeSite(data));
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function read(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    throw new SiteDataError(`Cannot read the site data file ${path}: ${(error as Error).message}`);
  }
}

/** Reads and checks the build data file. Synchronous, for next.config.ts. */
export function loadSite(path: string): SiteData {
  assert.ok(path !== "", "the site data path is empty");
  const fail = (reason: string) => new SiteDataError(`The site data file ${path} ${reason}`);
  const text = read(path);
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw fail("is not complete JSON. Write it again.");
  }
  if (!isObject(file) || file.version !== VERSION || !isObject(file.content)) {
    throw fail(`is not a site data file of version ${VERSION}. Write it again.`);
  }
  if (file.digest !== digestOf(file.content)) {
    throw fail("was changed after it was written. Write it again.");
  }
  const { release, items, blobs } = file.content as unknown as SiteData;
  if (release !== null && typeof release !== "string") throw fail("lacks its release.");
  if (!Array.isArray(items) || !Array.isArray(blobs)) throw fail("lacks its items or blobs.");
  const listed = new Set(blobs.map((blob) => blob.hash));
  return {
    release,
    items: items.map(({ kind, id, hash, data }) => {
      if (!ITEM_KINDS.includes(kind)) throw fail(`holds an item of unknown kind ${kind}.`);
      let item: Live;
      try {
        item = toLive(kind, id, data, hash);
      } catch (error) {
        throw fail(`holds an item that does not parse: ${(error as Error).message}`);
      }
      if (blobsOf(item).some((blob) => !listed.has(blob))) {
        throw fail(`does not list a file that ${kind} ${id} uses.`);
      }
      return item;
    }),
    blobs,
  };
}
