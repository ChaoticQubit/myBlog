import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requestBackup } from "@myblog/db/backup-queue";
import { closeAll } from "@myblog/db/client";
import { DEFAULT_FEATURES } from "@myblog/site/features";
import type { Embed } from "@myblog/site/passage-store";
import { DEFAULT_SITE_DESIGN, DEFAULT_SITE_IDENTITY, SITE_KEYS } from "@myblog/site/settings";
import type { BackPlan, Past, Review } from "@myblog/ui/admin/MakeLive";
import postgres from "postgres";
import { EmbedError } from "../../../packages/search/src/embed.ts";
import { migrate, realRun } from "../../../scripts/db.ts";
import { createDatabase, type Database } from "./database.ts";
import {
  backLine,
  countWaiting,
  type LiveDeps,
  liveRoutes,
  readBackPlan,
  readHistory,
} from "./make-live.ts";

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
  throw new Error(`make-live.db.test.ts: ${skipReason}`);
}

const scratch = `live_${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dir, "../../..");
const SECRET = "embed-secret-that-must-not-leak";

function urlFor(user: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${scratch}`;
  return url.toString();
}

const vectors: Embed = async (texts) => texts.map(() => Array(384).fill(0.05));
const embedDown: Embed = async () => {
  throw new EmbedError("the embed request failed (TimeoutError)");
};

test("a line of the go-back list must move something", () => {
  const same = { kind: "shelf" as const, id: "1", before: "a", after: "a", now: {}, next: {} };
  expect(() =>
    backLine(same, { working: new Map(), unreadable: new Set(), rows: new Map() }),
  ).toThrow("moves nothing");
});

test("the count is unknown, not a crash, when the database fails or hangs", async () => {
  const broken: Database = async () => {
    throw new Error("down");
  };
  expect(await countWaiting(broken)).toBeNull();
  const hung: Database = () => new Promise<never>(() => {});
  expect(await countWaiting(hung, 20)).toBeNull();
});

describe.skipIf(skipReason !== "")("make it live against the database", () => {
  let maintenance: postgres.Sql;
  let superSql: postgres.Sql;
  let database: Database;
  const answers: string[] = [];
  const logged: unknown[][] = [];

  const routes = (over: LiveDeps = {}) =>
    liveRoutes({
      database,
      embed: vectors,
      env: { EMBED_URL: "http://functions:9000", EMBED_SECRET: SECRET },
      log: (...line) => logged.push(line),
      backup: async () => "done",
      ...over,
    });
  let live = routes();

  const read = async (response: Response) => {
    const text = await response.text();
    answers.push(text);
    return { code: response.status, ...JSON.parse(text) };
  };

  const review = async (from = live): Promise<Review> => {
    const answer = await read(await from.review());
    expect(answer.code).toBe(200);
    return answer.review;
  };

  const post = async (
    handler: (request: Request) => Promise<Response>,
    value: unknown,
    save: string = randomUUID(),
  ) =>
    read(
      await handler(
        new Request("http://admin.localhost:4100/live/release", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ save, version: null, value }),
        }),
      ),
    );

  const keys = (drawn: Review) => drawn.changes.map((change) => change.key);
  const ship = async (leave: string[] = [], from = live) => {
    const drawn = await review(from);
    const picked = keys(drawn).filter((key) => !leave.includes(key));
    return post(from.release, { token: drawn.token, keys: picked });
  };

  const releases = async () =>
    Number((await superSql`select count(*)::int as n from releases`)[0]?.n);
  const liveTitles = async () =>
    (
      await superSql`select data ->> 'title' as title from public_items
        where kind = 'shelf' order by 1`
    ).map((row) => row.title);

  const book = async (title: string): Promise<string> => {
    const [row] = await superSql`insert into media_entries (kind, title, private)
      values ('book', ${title}, false) returning id::text as id`;
    return `shelf:${row?.id}`;
  };
  const idOf = (key: string) => key.split(":")[1] as string;

  async function seed(): Promise<void> {
    await superSql`truncate releases, release_items, live_items restart identity cascade`;
    await superSql`delete from media_entries`;
    await superSql`delete from persona_facts`;
    await superSql`delete from settings`;
    await superSql`delete from articles`;
    await superSql`delete from profile`;
    for (const [key, value] of [
      [SITE_KEYS.identity, DEFAULT_SITE_IDENTITY],
      [SITE_KEYS.design, DEFAULT_SITE_DESIGN],
      [SITE_KEYS.features, DEFAULT_FEATURES],
    ] as const) {
      await superSql`insert into settings (key, value, public)
        values (${key}, ${JSON.stringify(value)}::text::jsonb, true)`;
    }
    await superSql`insert into profile (name, body)
      values ('Sample Person', '{"version": 1, "blocks": []}')`;
  }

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

  beforeEach(async () => {
    live = routes();
    await seed();
  });

  afterAll(async () => {
    await closeAll();
    await superSql?.end();
    await maintenance?.unsafe(`drop database if exists ${scratch} with (force)`);
    await maintenance?.end();
  });

  test("a real backup of the database as it was is written before the release", async () => {
    const folder = mkdtempSync(join(tmpdir(), "live-backup-"));
    const base = new URL(adminUrl);
    const worker = Bun.spawn(["bun", "scripts/backup-worker.ts"], {
      cwd: root,
      env: {
        ...process.env,
        BACKUP_ROOT: folder,
        DATABASE_URL_LOCAL: urlFor(
          decodeURIComponent(base.username),
          decodeURIComponent(base.password),
        ),
      },
      stdout: "ignore",
    });
    try {
      await Bun.sleep(300);
      await book("Sample book");
      const backups = join(folder, "backups");
      live = routes({ backup: () => requestBackup(backups) });
      expect((await ship()).status).toBe("saved");
      const [name] = readdirSync(backups);
      const dump = readFileSync(join(backups, name as string), "utf8");
      expect(dump).toContain("Sample book");
      expect(dump).toMatch(/COPY public\.releases [^\n]*\n\\\.\n/);
    } finally {
      worker.kill();
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);

  test("a backup that cannot be made stops the release and says so", async () => {
    await book("Sample book");
    for (const outcome of ["failed", "not_running"] as const) {
      const answer = await ship([], routes({ backup: async () => outcome }));
      expect(answer.status).toBe("invalid");
      expect(answer.problems[0].reason).toStartWith("Nothing was made live.");
    }
    expect(await releases()).toBe(0);
    expect(await liveTitles()).toEqual([]);
  });

  test("going back is stopped by the same failed backup", async () => {
    await book("First book");
    expect((await ship()).status).toBe("saved");
    await book("Second book");
    expect((await ship()).status).toBe("saved");
    const history = await database(readHistory);
    const earlier = history.at(-1)?.id as string;
    const plan = await database((c) => readBackPlan(c, earlier));
    const answer = await post(routes({ backup: async () => "failed" }).back, {
      id: earlier,
      token: plan?.token,
      confirmed: true,
    });
    expect(answer.status).toBe("invalid");
    expect(await releases()).toBe(2);
  });

  test("the review lists each change with its area and what happened", async () => {
    await book("A sample book");
    const drawn = await review();
    expect(drawn.everReleased).toBe(false);
    expect(drawn.blockers).toEqual([]);
    expect(drawn.changes.map(({ title, area, happened }) => [title, area, happened])).toEqual(
      expect.arrayContaining([
        ["A sample book", "Shelf", "new"],
        ["Site settings", "Settings", "new"],
        ["Profile: Sample Person", "About you", "new"],
      ]),
    );
  });

  test("only the picked changes ship, and the count follows", async () => {
    const kept = await book("Kept back");
    await book("Sent out");
    expect(await countWaiting(database)).toBe(4);
    const answer = await ship([kept]);
    expect(answer).toMatchObject({
      code: 200,
      status: "saved",
      value: { count: 3, rebuild: "not_connected", search: "done" },
    });
    expect(await liveTitles()).toEqual(["Sent out"]);
    expect(await countWaiting(database)).toBe(1);
    expect((await review()).everReleased).toBe(true);
  });

  test("a review drawn before the working copy changed ships nothing", async () => {
    const key = await book("First words");
    const drawn = await review();
    await superSql`update media_entries set title = 'Other words' where id = ${idOf(key)}`;
    const answer = await post(live.release, { token: drawn.token, keys: keys(drawn) });
    expect(answer).toMatchObject({ code: 409, status: "conflict" });
    expect(await releases()).toBe(0);
  });

  test("a review drawn before the live site changed ships nothing", async () => {
    await ship();
    await book("One");
    const drawn = await review();
    const other = routes();
    await book("Two");
    await ship([], other);
    const answer = await post(live.release, { token: drawn.token, keys: keys(drawn) });
    expect(answer.status).toBe("conflict");
    expect(await releases()).toBe(2);
  });

  test("a repeated request and a second press make one release", async () => {
    await book("Once");
    const drawn = await review();
    const value = { token: drawn.token, keys: keys(drawn) };
    const save = randomUUID();
    const first = await post(live.release, value, save);
    const again = await post(live.release, value, save);
    expect(again).toEqual(first);
    expect((await post(live.release, value)).status).toBe("conflict");
    expect((await post(routes().release, value, save)).status).toBe("conflict");
    expect(await releases()).toBe(1);
  });

  test("two presses at once make one release", async () => {
    await book("Race");
    const drawn = await review();
    const value = { token: drawn.token, keys: keys(drawn) };
    const both = await Promise.all([post(live.release, value), post(routes().release, value)]);
    expect(both.map((answer) => answer.status).sort()).toEqual(["conflict", "saved"]);
    expect(await releases()).toBe(1);
  });

  test("a blocked release names the item, says why and where to fix it", async () => {
    await ship();
    await superSql`delete from profile`;
    const drawn = await review();
    expect(drawn.blockers).toEqual([
      { title: "Profile", sentence: expect.stringContaining("is missing"), href: "/about" },
    ]);
    const answer = await post(live.release, { token: drawn.token, keys: keys(drawn) });
    expect(answer).toMatchObject({ code: 422, status: "invalid" });
    expect(answer.problems[0]).toMatchObject({ title: "Profile", href: "/about" });
    expect(await releases()).toBe(1);
  });

  test("an essay the site cannot read links to its own page", async () => {
    const [essay] = await superSql`insert into articles (slug, title, summary, state,
        published_on, body)
      values ('broken', 'Broken', 'Words.', 'ready', '2026-01-02', '{"version": 1, "blocks": [{"type": "nothing"}]}'::jsonb)
      returning id::text as id`;
    const drawn = await review();
    expect(drawn.unreadable[0]).toMatchObject({ href: `/writing/${essay?.id}` });
  });

  test("an item that cannot be read is named and is not offered", async () => {
    await superSql`update settings set value = '"not settings"'::jsonb
      where key = ${SITE_KEYS.identity}`;
    const drawn = await review();
    expect(drawn.unreadable[0]).toMatchObject({ title: "Site settings", href: "/settings" });
    expect(drawn.unreadable[0]?.sentence).not.toContain("site_identity");
    expect(keys(drawn)).not.toContain("site:site");
  });

  test("tells removed, private, switched and a withdrawn fact apart", async () => {
    const gone = await book("Deleted later");
    const hidden = await book("Hidden later");
    const [fact] = await superSql`insert into persona_facts (label, body, audience, approved_at)
      values ('Works in Go', 'Mostly.', 'public', now() - interval '1 day')
      returning id::text as id`;
    await superSql`insert into articles (slug, title, summary, state, published_on, body)
      values ('gone-essay', 'Gone essay', 'A sample.', 'withdrawn', '2026-01-01',
        '{"version": 1, "blocks": []}')`;
    const first = (await review()).changes.find((change) => change.key.startsWith("article:"));
    expect(first).toMatchObject({ happened: "new", detail: expect.stringContaining("Withdrawn") });
    await ship();
    await superSql`delete from media_entries where id = ${idOf(gone)}`;
    await superSql`update media_entries set private = true where id = ${idOf(hidden)}`;
    await superSql`update persona_facts set revoked_at = now() where id = ${fact?.id}`;
    await superSql`update settings
      set value = ${JSON.stringify({ ...DEFAULT_FEATURES, shelf: false })}::text::jsonb
      where key = ${SITE_KEYS.features}`;
    const by = new Map((await review()).changes.map((change) => [change.key, change]));
    expect(by.get(gone)).toMatchObject({ happened: "removed", urgent: false });
    expect(by.get(hidden)).toMatchObject({ happened: "private" });
    expect(by.get(`fact:${fact?.id}`)).toMatchObject({ urgent: true, happened: "private" });
    expect(by.get("site:site")).toMatchObject({ happened: "switched", title: "Shelf" });
    expect(by.get("site:site")?.detail).toBe("Turned off: Shelf.");
  });

  test("a failed embedding keeps the release and can be tried again", async () => {
    const down = routes({ embed: embedDown });
    await book("Searchable");
    const answer = await ship([], down);
    expect(answer).toMatchObject({ status: "saved", value: { search: "behind" } });
    expect(await releases()).toBe(1);
    expect(await liveTitles()).toEqual(["Searchable"]);
    expect((await review(down)).searchBehind).toBe(true);
    expect((await post(down.search, {})).value).toEqual({ search: "behind" });
    expect((await post(live.search, {})).value).toEqual({ search: "done" });
    expect((await review()).searchBehind).toBe(false);
  });

  test("an embedding that never answers does not hold the answer back", async () => {
    const hung = routes({ embed: () => new Promise<never>(() => {}), embedDeadlineMs: 50 });
    await book("Waiting");
    expect((await ship([], hung)).value.search).toBe("behind");
  });

  test("a rebuild that fails is said and keeps the release", async () => {
    const failing = routes({
      rebuild: async () => {
        throw new Error("hook");
      },
    });
    expect((await ship([], failing)).value.rebuild).toBe("failed");
    expect(await releases()).toBe(1);
  });

  async function twoVersions() {
    const hidden = await book("Old diary");
    const dropped = await book("Dropped book");
    await ship();
    await superSql`update media_entries set private = true where id = ${idOf(hidden)}`;
    await superSql`delete from media_entries where id = ${idOf(dropped)}`;
    const added = await book("New book");
    await ship();
    const history: Past[] = await database((c) => readHistory(c));
    return { hidden, dropped, added, first: history.at(-1)?.id as string };
  }

  const plan = async (id: string): Promise<BackPlan> => {
    const found = await database((c) => readBackPlan(c, id));
    expect(found).not.toBeNull();
    return found as BackPlan;
  };

  test("the list of releases says which one is live", async () => {
    await twoVersions();
    const history = await database((c) => readHistory(c));
    expect(history.map((past) => past.state)).toEqual(["live", "earlier"]);
    expect(history[0]?.changes.map((change) => change.happened).sort()).toEqual([
      "new",
      "removed",
      "removed",
    ]);
  });

  test("going back lists what returns and restores exactly that", async () => {
    const { hidden, dropped, added, first } = await twoVersions();
    const drawn = await plan(first);
    expect(drawn.lines.map(({ key, effect, mark }) => [key, effect, mark]).sort()).toEqual(
      [
        [added, "leaves", null],
        [dropped, "returns", "gone"],
        [hidden, "returns", "private"],
      ].sort(),
    );
    const value = { id: first, token: drawn.token, confirmed: true };
    const answer = await post(live.back, value);
    expect(answer).toMatchObject({ status: "saved", value: { count: 3 } });
    expect(await liveTitles()).toEqual(["Dropped book", "Old diary"]);
    const made = await superSql`select kind || ':' || item_id as key from release_items
      where release_id = (select max(id) from releases) order by 1`;
    expect(made.map((row) => row.key)).toEqual(drawn.lines.map((line) => line.key).sort());
    expect((await post(live.back, value)).status).toBe("conflict");
    expect(await releases()).toBe(3);
  });

  test("going back needs the confirmation and a list that is still true", async () => {
    const { first } = await twoVersions();
    const drawn = await plan(first);
    const unconfirmed = await post(live.back, { id: first, token: drawn.token, confirmed: false });
    expect(unconfirmed.status).toBe("invalid");
    await superSql`update media_entries set private = false where title = 'Old diary'`;
    const stale = await post(live.back, { id: first, token: drawn.token, confirmed: true });
    expect(stale.status).toBe("conflict");
    expect(await releases()).toBe(2);
    expect(await database((c) => readBackPlan(c, "999"))).toBeNull();
    expect(await database((c) => readBackPlan(c, "1; drop table x"))).toBeNull();
  });

  test("refuses a request that is not the agreed shape", async () => {
    for (const value of [null, {}, { token: "x", keys: ["a"] }, { token: "0".repeat(64) }]) {
      expect((await post(live.release, value)).status).toBe("invalid");
    }
    const token = (await review()).token;
    expect((await post(live.release, { token, keys: [] })).status).toBe("invalid");
    expect((await post(live.release, { token, keys: ["shelf:999"] })).status).toBe("conflict");
    expect(await releases()).toBe(0);
  });

  test("no answer carries a secret or SQL, also when the database fails", async () => {
    const broken = routes({
      database: async () => {
        throw new Error(`select password from roles -- ${SECRET}`);
      },
    });
    const drawn = await read(await broken.review());
    expect(drawn).toMatchObject({ code: 500, status: "unexpected" });
    const posted = await post(broken.release, { token: "0".repeat(64), keys: ["a:b"] });
    expect(posted).toMatchObject({ code: 500, status: "unexpected" });
    expect(answers.length).toBeGreaterThan(20);
    for (const answer of answers) {
      expect(answer).not.toContain(SECRET);
      expect(answer).not.toContain(passwords.owner_admin);
      expect(answer).not.toMatch(/\bselect |\binsert |postgres:\/\/|DATABASE_URL/i);
    }
  });
});
