import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { closeAll } from "@myblog/db/client";
import { diff } from "@myblog/site/diff";
import { DEFAULT_FEATURES } from "@myblog/site/features";
import { readLive } from "@myblog/site/live";
import { pageAt } from "@myblog/site/pages/route";
import { release } from "@myblog/site/release";
import { DEFAULT_SITE_DESIGN, DEFAULT_SITE_IDENTITY, SITE_KEYS } from "@myblog/site/settings";
import { readWorking } from "@myblog/site/working";
import postgres from "postgres";
import { migrate, realRun } from "../../../scripts/db.ts";
import { createDatabase, type Database } from "./database.ts";
import { mediaRoute } from "./pictures.ts";
import { type Preview, readPreview } from "./preview-site.ts";

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const passwords = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};

async function reachable(): Promise<string> {
  if (adminUrl === "") return "DATABASE_URL_LOCAL is not set";
  if (Object.values(passwords).includes("")) return "a role password is not set";
  const probe = postgres(adminUrl, { max: 1, connect_timeout: 3, onnotice: () => {} });
  try {
    await probe`select 1`;
    return "";
  } catch (error) {
    return `database is not reachable: ${(error as Error).message}`;
  } finally {
    await probe.end({ timeout: 1 });
  }
}

const skipReason = await reachable();
if (skipReason !== "" && process.env.REQUIRE_DB === "1") {
  throw new Error(`preview-site.db.test.ts: ${skipReason}`);
}

const scratch = `preview_${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dir, "../../..");
const SECRET = "embed-secret-that-must-not-leak";

function urlFor(user: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${scratch}`;
  return url.toString();
}

describe.skipIf(skipReason !== "")("the preview against the database", () => {
  let maintenance: postgres.Sql;
  let superSql: postgres.Sql;
  let database: Database;

  beforeAll(async () => {
    maintenance = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await maintenance.unsafe(`create database ${scratch}`);
    const base = new URL(adminUrl);
    migrate(
      {
        run: realRun,
        env: {
          DATABASE_URL_LOCAL: urlFor(
            decodeURIComponent(base.username),
            decodeURIComponent(base.password),
          ),
          WEB_READER_PASSWORD: passwords.web_reader,
          INDEXER_PASSWORD: passwords.indexer,
          OWNER_ADMIN_PASSWORD: passwords.owner_admin,
        },
        dotenv: () => ({}),
        now: () => new Date(),
        root,
        log: () => {},
      },
      "local",
      "packages/db/migrations",
    );
    superSql = postgres(
      urlFor(decodeURIComponent(base.username), decodeURIComponent(base.password)),
      { max: 2, onnotice: () => {} },
    );
    database = createDatabase(() => urlFor("owner_admin", passwords.owner_admin));
  }, 120_000);

  afterAll(async () => {
    await closeAll();
    await superSql?.end();
    await maintenance?.unsafe(`drop database if exists ${scratch} with (force)`);
    await maintenance?.end();
  });

  const features = async (over: object) => {
    await superSql`update settings set value = ${JSON.stringify({ ...DEFAULT_FEATURES, ...over })}::text::jsonb
      where key = ${SITE_KEYS.features}`;
  };

  beforeEach(async () => {
    await superSql`truncate releases, release_items, live_items restart identity cascade`;
    await superSql`delete from media_entries`;
    await superSql`delete from settings`;
    await superSql`delete from profile`;
    for (const [key, value] of [
      [SITE_KEYS.identity, DEFAULT_SITE_IDENTITY],
      [SITE_KEYS.design, DEFAULT_SITE_DESIGN],
      [SITE_KEYS.features, { ...DEFAULT_FEATURES, shelf: true }],
    ] as const) {
      await superSql`insert into settings (key, value, public)
        values (${key}, ${JSON.stringify(value)}::text::jsonb, true)`;
    }
    await superSql`insert into profile (name, body)
      values ('Sample Person', '{"version": 1, "blocks": []}')`;
  });

  const publish = async () => {
    await database(async (connection) => {
      const working = await readWorking(connection);
      const released = await release(
        connection,
        diff(working.snapshots, await readLive(connection), working.problems),
        null,
      );
      expect(released).toMatchObject({ ok: true });
    });
  };

  const book = (title: string) =>
    superSql`insert into media_entries (kind, title, private) values ('book', ${title}, false)`;

  const read = (version: "changes" | "live") => readPreview(version, { database, log: () => {} });

  const shelf = (preview: Preview) => {
    if (preview.state !== "site") return preview.state;
    const page = pageAt(preview.site, "/shelf");
    return page.name === "shelf" ? JSON.stringify(page.data) : page.name;
  };

  test("before the first release, live now is the empty site and the changes are a site", async () => {
    expect((await read("live")).state).toBe("unreleased");
    expect((await read("changes")).state).toBe("site");
  });

  test("a changed item is seen only with your changes", async () => {
    await book("The First Title");
    await publish();
    await superSql`update media_entries set title = 'The Second Title'`;
    expect(shelf(await read("changes"))).toContain("The Second Title");
    expect(shelf(await read("live"))).toContain("The First Title");
    expect(shelf(await read("live"))).not.toContain("The Second Title");
  });

  test("a feature turned off is gone with your changes and stays in live now", async () => {
    await book("A Kept Book");
    await publish();
    await features({ shelf: false });
    expect(shelf(await read("changes"))).toBe("notFound");
    expect(shelf(await read("live"))).toContain("A Kept Book");
  });

  test("changes Make it live would refuse are named, and nothing is drawn", async () => {
    await superSql`delete from profile`;
    const preview = await read("changes");
    expect(preview).toMatchObject({ state: "refused" });
    expect(JSON.stringify(preview)).toContain("is missing");
  });

  test("a database that cannot be read is said so, with no detail", async () => {
    const broken: Database = async () => {
      throw new Error("secret-host refused");
    };
    const preview = await readPreview("changes", { database: broken, log: () => {} });
    expect(preview).toEqual({ state: "unreadable" });
  });

  test("a live picture deleted since is still served, for live now", async () => {
    const bytes = new Uint8Array([1, 2, 3, randomBytes(1)[0] ?? 0]);
    const hash = createHash("sha256").update(bytes).digest("hex");
    const id = randomUUID();
    await superSql`insert into blobs (hash, mime, bytes) values (${hash}, 'image/webp', ${bytes})`;
    await database(async (connection) => {
      const working = await readWorking(connection);
      const changes = diff(working.snapshots, await readLive(connection), working.problems);
      const data = { alt: "A sample", variants: [{ width: 2, height: 2, blob: hash }] };
      const after = { kind: "asset" as const, id, data };
      const asset = { kind: "asset" as const, id, title: "A sample", change: "added" as const };
      const released = await release(
        connection,
        [...changes, { ...asset, before: null, after } as unknown as (typeof changes)[number]],
        null,
      );
      expect(released).toMatchObject({ ok: true });
    });
    const answer = await mediaRoute({ database })(
      new Request(`http://admin.localhost:4100/media/${hash}-2.webp`),
    );
    expect(answer.status).toBe(200);
  });

  test("reading it releases nothing", async () => {
    await book("Unreleased");
    await read("changes");
    const [row] = await superSql`select count(*)::int as n from releases`;
    expect(row?.n).toBe(0);
  });
});
