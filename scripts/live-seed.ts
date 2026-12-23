import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { closeAll, connect, type Env } from "../packages/db/src/client";
import { diff } from "../packages/site/src/diff";
import { DEFAULT_FEATURES, type Features } from "../packages/site/src/features";
import { readLive } from "../packages/site/src/live";
import { release, rollback } from "../packages/site/src/release";
import { SITE_KEYS } from "../packages/site/src/settings";
import { readWorking } from "../packages/site/src/working";
import { connectionEnv, realRun } from "./db";
import { createScratchDatabase } from "./scratch-db";

/** Why no scratch database can be made here, or an empty text when one can. */
export async function noLocalDatabase(env: Env = process.env): Promise<string> {
  const needed = [
    "DATABASE_URL_LOCAL",
    "WEB_READER_PASSWORD",
    "INDEXER_PASSWORD",
    "OWNER_ADMIN_PASSWORD",
  ];
  const missing = needed.filter((name) => (env[name] ?? "") === "");
  if (missing.length > 0) return `${missing.join(", ")} not set`;
  const { status } = realRun("psql", ["-X", "-At", "-c", "select 1"], {
    env: connectionEnv(env.DATABASE_URL_LOCAL ?? "", "postgres"),
  });
  return status === 0 ? "" : "the local database is not reachable";
}

type Value = string | number | boolean | null;
export type Row = Record<string, Value>;

export const says = (text: string): string =>
  JSON.stringify({
    version: 1,
    blocks: [{ id: "p", type: "paragraph", content: [{ type: "text", text }] }],
  });

export const article = (slug: string, word: string, state = "ready"): Row => ({
  slug,
  title: `Essay ${slug}`,
  summary: "Sample summary.",
  state,
  published_on: "2026-01-02",
  body: says(`This essay is about ${word}.`),
});

export const unfinished = (slug: string, word: string, published: boolean): Row => ({
  slug,
  title: `Idea ${slug}`,
  question: "Sample question?",
  status: "exploring",
  last_touched: "2026-01-03",
  published,
  body: says(`An idea about ${word}.`),
});

export const project = (slug: string, word: string, over: Row = {}): Row => ({
  slug,
  title_override: `Project ${slug}`,
  summary_override: `Built around ${word}.`,
  hidden: false,
  ...over,
});

export const shelf = (title: string, word: string, secret: boolean): Row => ({
  kind: "book",
  title,
  note: `Kept for ${word}.`,
  private: secret,
});

/**
 * A scratch database that is filled through its working tables and released the way the owner
 * releases, so a test reads only what a real release stores.
 */
export async function liveDatabase(prefix: string) {
  const scratch = createScratchDatabase(`${prefix}_${randomBytes(6).toString("hex")}`);
  const owner = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: scratch.urlFor("owner_admin") });
  const admin = owner.sql;
  const env: Env = { DATABASE_URL_WEB_READER: scratch.urlFor("web_reader") };

  async function insert(table: string, row: Row): Promise<string> {
    const [created] = await admin`insert into ${admin(table)} ${admin(row)} returning *`;
    return String(created?.id ?? "");
  }

  async function update(table: string, id: string, row: Row): Promise<void> {
    const done = await admin`update ${admin(table)} set ${admin(row)} where id::text = ${id}`;
    assert.equal(done.count, 1, `no row ${id} in ${table}`);
  }

  async function publish(): Promise<string> {
    const working = await readWorking(owner);
    assert.deepEqual(working.problems, [], "the seeded content can be released");
    const changes = diff(working.snapshots, await readLive(owner), working.problems);
    const released = await release(owner, changes, null);
    assert.ok(released.ok, `the release was refused: ${JSON.stringify(released)}`);
    return released.id;
  }

  await insert("profile", {
    name: "Sample Person",
    short_bio: "Sample.",
    long_bio: "Sample.",
    body: says("Sample."),
  });

  async function features(over: Partial<Features>): Promise<void> {
    const value = JSON.stringify({ ...DEFAULT_FEATURES, chat: true, unfinished: true, ...over });
    await admin`insert into settings (key, value, public)
      values (${SITE_KEYS.features}, ${value}, true)
      on conflict (key) do update set value = excluded.value`;
  }

  return {
    env,
    owner,
    admin,
    insert,
    update,
    publish,
    features,
    rollback: async (to: string): Promise<void> => {
      assert.ok((await rollback(owner, to)).ok, "the rollback was refused");
    },
    async drop(): Promise<void> {
      await closeAll();
      scratch.drop();
    },
  };
}

export type LiveDatabase = Awaited<ReturnType<typeof liveDatabase>>;
