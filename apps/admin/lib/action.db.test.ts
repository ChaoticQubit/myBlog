import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { closeAll } from "@myblog/db/client";
import postgres from "postgres";
import { migrate, realRun } from "../../../scripts/db.ts";
import { type ActionRoute, action } from "./action.ts";
import { createDatabase, type Database } from "./database.ts";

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
  throw new Error(`action.db.test.ts: ${skipReason}`);
}

const scratch = `action_${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dir, "../../..");

function urlFor(user: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${scratch}`;
  return url.toString();
}

type Article = { id: string | null; slug: string; title: string; fail?: boolean };

const articles: ActionRoute<Article, Article> = {
  parse: (value) => ({ ok: true, data: value as Article }),
  save: async (tx, input, version) => {
    const [row] =
      input.id === null
        ? await tx`insert into articles (slug, title, body)
            values (${input.slug}, ${input.title}, '{"version": 1, "blocks": []}')
            returning id::text as id, version::text as version`
        : await tx`update articles set slug = ${input.slug}, title = ${input.title}
            where id = ${input.id} and version = ${version}
            returning id::text as id, version::text as version`;
    if (row === undefined) {
      const [stored] = await tx`select version::text as version from articles
        where id = ${input.id}`;
      return stored === undefined
        ? { status: "not_found" }
        : { status: "conflict", version: String(stored.version) };
    }
    if (input.fail) await tx`select 1 / 0`;
    return {
      status: "saved",
      version: String(row.version),
      value: { id: String(row.id), slug: input.slug, title: input.title },
    };
  },
};

describe.skipIf(skipReason !== "")("save handler against articles", () => {
  let maintenance: postgres.Sql;
  let url = "";
  let database: Database;
  const logged: unknown[][] = [];
  const answers: string[] = [];
  let handler: (request: Request) => Promise<Response>;

  const send = async (
    value: unknown,
    version: string | null,
    over: { save?: string; route?: (request: Request) => Promise<Response> } = {},
  ) => {
    const response = await (over.route ?? handler)(
      new Request("http://admin.localhost:4100/articles/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ save: over.save ?? randomUUID(), version, value }),
      }),
    );
    const text = await response.text();
    answers.push(text);
    return JSON.parse(text);
  };

  const rows = () =>
    database(
      (c) => c.sql`select slug, title, version::text as version from articles order by slug`,
    );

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
    url = urlFor("owner_admin", passwords.owner_admin);
    database = createDatabase(() => url);
    handler = action(articles, { database, log: (...line) => logged.push(line) });
  }, 120_000);

  afterAll(async () => {
    await closeAll();
    await maintenance?.unsafe(`drop database if exists ${scratch} with (force)`);
    await maintenance?.end({ timeout: 5 });
  });

  test("saves a new row, then an edit with the version it was given", async () => {
    const created = await send({ id: null, slug: "first", title: "One" }, null);
    expect(created).toMatchObject({ status: "saved", version: "1" });
    const edited = await send({ ...created.value, title: "Two" }, created.version);
    expect(edited).toMatchObject({ status: "saved", version: "2" });
    expect([...(await rows())]).toEqual([{ slug: "first", title: "Two", version: "2" }]);
  });

  test("a stale version is a conflict that names the stored one and writes nothing", async () => {
    const created = await send({ id: null, slug: "stale", title: "One" }, null);
    await send({ ...created.value, title: "Two" }, "1");
    expect(await send({ ...created.value, title: "Late" }, "1")).toEqual({
      status: "conflict",
      version: "2",
    });
    expect((await rows()).find((r) => r.slug === "stale")?.title).toBe("Two");
  });

  test("an unknown row is not found", async () => {
    const value = { id: randomUUID(), slug: "ghost", title: "x" };
    expect(await send(value, "1")).toEqual({ status: "not_found" });
  });

  test("a taken address is a problem on the slug field and is not logged", async () => {
    await send({ id: null, slug: "taken", title: "One" }, null);
    const before = logged.length;
    const answer = await send({ id: null, slug: "taken", title: "Two" }, null);
    expect(answer.status).toBe("invalid");
    expect(answer.problems).toMatchObject([{ path: "slug" }]);
    expect(logged.length).toBe(before);
  });

  test("a check constraint gets the plain fallback", async () => {
    const answer = await send({ id: null, slug: "Not A Slug", title: "x" }, null);
    expect(answer).toMatchObject({ status: "invalid", problems: [{ path: "" }] });
  });

  test("a save that throws halfway rolls back and is logged once", async () => {
    const created = await send({ id: null, slug: "half", title: "Kept" }, null);
    const before = logged.length;
    const answer = await send({ ...created.value, title: "Lost", fail: true }, "1");
    expect(Object.keys(answer).sort()).toEqual(["id", "status"]);
    expect(logged.length).toBe(before + 1);
    expect((await rows()).find((r) => r.slug === "half")).toMatchObject({
      title: "Kept",
      version: "1",
    });
  });

  test("a save that writes and then answers anything but saved is rolled back", async () => {
    const route = action(
      {
        parse: (value) => ({ ok: true as const, data: value }),
        save: async (tx) => {
          await tx`insert into articles (slug, body)
            values ('undone', '{"version": 1, "blocks": []}')`;
          return { status: "conflict" as const, version: "9" };
        },
      },
      { database },
    );
    expect(await send({}, null, { route })).toEqual({ status: "conflict", version: "9" });
    expect((await rows()).some((r) => r.slug === "undone")).toBe(false);
  });

  test("an empty version from a save trips an assertion and nothing is kept", async () => {
    const seen: unknown[][] = [];
    const route = action(
      {
        parse: () => ({ ok: true as const, data: null }),
        save: async (tx) => {
          await tx`insert into articles (slug, body)
            values ('unversioned', '{"version": 1, "blocks": []}')`;
          return { status: "saved" as const, version: "", value: null };
        },
      },
      { database, log: (...line) => seen.push(line) },
    );
    expect((await send({}, null, { route })).status).toBe("unexpected");
    expect(JSON.stringify(seen)).toContain("a saved row needs a version");
    expect((await rows()).some((r) => r.slug === "unversioned")).toBe(false);
  });

  test("the same save sent again answers again without writing again", async () => {
    const save = randomUUID();
    const value = { id: null, slug: "once", title: "One" };
    const [first, again] = await Promise.all([
      send(value, null, { save }),
      send(value, null, { save }),
    ]);
    expect(again).toEqual(first);
    expect(await send(value, null, { save })).toEqual(first);
    expect((await rows()).filter((r) => r.slug === "once")).toHaveLength(1);
    expect((await send(value, null)).status).toBe("invalid");
  });

  test("a changed connection string lets the running query finish on the old pool", async () => {
    const running = database(async (c) => {
      const [row] = await c.sql`select pg_sleep(7), 'done' as state`;
      return row?.state;
    });
    await Bun.sleep(500);
    url = `${url}?application_name=replaced`;
    const [row] = await database((c) => c.sql`select current_setting('application_name') as name`);
    expect(row?.name).toBe("replaced");
    expect(await running).toBe("done");
  }, 30_000);

  test("no answer and no log line carries a password, and no answer carries SQL", () => {
    const said = answers.join("\n");
    expect(said).not.toContain(passwords.owner_admin);
    expect(said).not.toMatch(/insert into|select |articles_|division by zero|postgres:/i);
    expect(JSON.stringify(logged)).not.toContain(passwords.owner_admin);
  });
});
