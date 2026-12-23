import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { closeAll } from "@myblog/db/client";
import { diff } from "@myblog/site/diff";
import { DEFAULT_FEATURES } from "@myblog/site/features";
import { DEFAULT_SITE_DESIGN, DEFAULT_SITE_IDENTITY, SITE_KEYS } from "@myblog/site/settings";
import { readWorking } from "@myblog/site/working";
import type { SaveAnswer } from "@myblog/ui/admin/useSave";
import postgres from "postgres";
import { migrate, realRun } from "../../../scripts/db.ts";
import { createDatabase, type Database } from "./database.ts";
import { type Part, readStoredSite, settingsRoutes } from "./settings.ts";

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
  throw new Error(`settings.db.test.ts: ${skipReason}`);
}

const scratch = `settings_${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dir, "../../..");

function urlFor(user: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${scratch}`;
  return url.toString();
}

describe.skipIf(skipReason !== "")("the settings save routes", () => {
  let maintenance: postgres.Sql;
  let url = "";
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
    url = urlFor("owner_admin", passwords.owner_admin);
    database = createDatabase(() => url);
  }, 120_000);

  afterAll(async () => {
    await closeAll();
    await maintenance?.unsafe(`drop database if exists ${scratch} with (force)`);
    await maintenance?.end({ timeout: 5 });
  });

  beforeEach(async () => {
    await database((c) => c.sql`delete from settings where key like 'site\_%'`);
  });

  async function send(part: Part, value: unknown, version: string | null) {
    const routes = settingsRoutes({ database, log: () => {} });
    const response = await routes[part](
      new Request(`http://admin.localhost:4100/settings/save/${part}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ save: randomUUID(), version, value }),
      }),
    );
    return (await response.json()) as SaveAnswer<unknown>;
  }

  async function saved(part: Part, value: unknown, version: string | null): Promise<string> {
    const answer = await send(part, value, version);
    if (answer.status !== "saved") throw new Error(JSON.stringify(answer));
    return answer.version;
  }

  const stored = (key: string) =>
    database(async (c) => {
      const [found] = await c.sql<
        { value: unknown; public: boolean; type: string; version: string }[]
      >`
        select value, public, jsonb_typeof(value) as type, updated_at::text as version
        from settings where key = ${key}`;
      return found;
    });

  const identity = { ...DEFAULT_SITE_IDENTITY, name: "Sample Person" };

  test("a first save writes a public row that readStoredSite gives back", async () => {
    const version = await saved("identity", identity, null);
    expect(await stored(SITE_KEYS.identity)).toEqual({
      value: identity,
      public: true,
      type: "object",
      version,
    });
    expect((await readStoredSite(database)).identity).toEqual({
      kind: "ok",
      version,
      data: identity,
      hidden: false,
    });
  });

  test("two quick saves in a row both land, each with a new version", async () => {
    const first = await saved("identity", identity, null);
    const second = await saved("identity", { ...identity, name: "Two" }, first);
    const third = await saved("identity", { ...identity, name: "Three" }, second);
    expect(new Set([first, second, third]).size).toBe(3);
  });

  test("a save from an old version is a conflict and changes nothing", async () => {
    const first = await saved("identity", identity, null);
    const second = await saved("identity", { ...identity, name: "Tab one" }, first);
    expect(await send("identity", { ...identity, name: "Tab two" }, first)).toEqual({
      status: "conflict",
      version: second,
    });
    expect(await send("identity", { ...identity, name: "Tab two" }, null)).toEqual({
      status: "conflict",
      version: second,
    });
    expect((await stored(SITE_KEYS.identity))?.value).toEqual({ ...identity, name: "Tab one" });
  });

  test("of two saves at once from one version exactly one wins", async () => {
    for (const round of ["no row yet", "a row"]) {
      const from = (await stored(SITE_KEYS.identity))?.version ?? null;
      const answers = await Promise.all([
        send("identity", { ...identity, name: `${round} A` }, from),
        send("identity", { ...identity, name: `${round} B` }, from),
      ]);
      expect(answers.map((each) => each.status).sort()).toEqual(["conflict", "saved"]);
    }
  });

  test("a row that is gone answers not found", async () => {
    const version = await saved("identity", identity, null);
    await database((c) => c.sql`delete from settings where key = ${SITE_KEYS.identity}`);
    expect(await send("identity", identity, version)).toEqual({ status: "not_found" });
  });

  test("an unknown key is refused and nothing is written", async () => {
    for (const [part, value] of [
      ["identity", { ...identity, admin: true }],
      ["design", { ...DEFAULT_SITE_DESIGN, admin: true }],
      ["features", { ...DEFAULT_FEATURES, admin: true }],
    ] as const) {
      expect(await send(part, value, null)).toEqual({
        status: "invalid",
        problems: [{ path: "", reason: "It holds a setting that is not known: admin." }],
      });
    }
    expect(await stored(SITE_KEYS.features)).toBeUndefined();
  });

  test("a setting left out is refused instead of being reset", async () => {
    const { shelf: _, ...features } = DEFAULT_FEATURES;
    expect((await send("features", features, null)).status).toBe("invalid");
    expect((await send("identity", { name: "Only a name" }, null)).status).toBe("invalid");
    expect((await send("features", null, null)).status).toBe("invalid");
  });

  test("a field problem comes back at its field in plain words", async () => {
    const answer = await send(
      "identity",
      { ...identity, origin: "https://example.com/", language: "english!" },
      null,
    );
    expect(answer).toEqual({
      status: "invalid",
      problems: [
        {
          path: "origin",
          reason: "Write it like https://example.com, with nothing after the name.",
        },
        { path: "language", reason: "Write a language tag such as en, fr or pt-BR." },
      ],
    });
  });

  test("a design outside the registry is refused", async () => {
    for (const change of [
      { templateId: "gone" },
      { templateId: "fixture" },
      { accent: "#000000" },
      { colorMode: "sepia" },
    ]) {
      const answer = await send("design", { ...DEFAULT_SITE_DESIGN, ...change }, null);
      expect(answer.status).toBe("invalid");
    }
    expect(await stored(SITE_KEYS.design)).toBeUndefined();
    await saved("design", { ...DEFAULT_SITE_DESIGN, accent: "#A9C181" }, null);
    expect((await stored(SITE_KEYS.design))?.value).toEqual({
      ...DEFAULT_SITE_DESIGN,
      accent: "#a9c181",
    });
  });

  test("a broken row is put back to the defaults only by a save", async () => {
    await database(
      (c) => c.sql`insert into settings (key, value, public)
        values (${SITE_KEYS.design}, '{"templateId": "gone", "extra": 1}'::text::jsonb, true)`,
    );
    const broken = (await readStoredSite(database)).design;
    if (broken.kind !== "broken") throw new Error(broken.kind);
    expect((await stored(SITE_KEYS.design))?.version).toBe(broken.version);
    await saved("design", broken.defaults, broken.version);
    expect((await readStoredSite(database)).design).toMatchObject({
      kind: "ok",
      data: DEFAULT_SITE_DESIGN,
    });
  });

  test("saving a private row makes it public", async () => {
    await database(
      (c) => c.sql`insert into settings (key, value) values (${SITE_KEYS.features}, '{}')`,
    );
    const hidden = (await readStoredSite(database)).features;
    if (hidden.kind !== "ok") throw new Error(hidden.kind);
    expect(hidden.hidden).toBe(true);
    await saved("features", hidden.data, hidden.version);
    expect((await stored(SITE_KEYS.features))?.public).toBe(true);
  });

  test("readWorking and diff report exactly the one change that was saved", async () => {
    const before = await database((c) => readWorking(c));
    const live = before.snapshots.map((each) => ({ ...each, hash: "0".repeat(64) }));
    expect(diff(before.snapshots, live, before.problems)).toEqual([]);
    await saved("features", { ...DEFAULT_FEATURES, shelf: false }, null);
    const after = await database((c) => readWorking(c));
    expect(after.problems).toEqual([]);
    expect(diff(after.snapshots, live, after.problems)).toMatchObject([
      {
        kind: "site",
        change: "edited",
        after: { data: { features: { ...DEFAULT_FEATURES, shelf: false } } },
      },
    ]);
  });
});
