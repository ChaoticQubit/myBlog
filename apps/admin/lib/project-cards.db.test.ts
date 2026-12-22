import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { type Connection, closeAll, connect } from "@myblog/db/client";
import { diff } from "@myblog/site/diff";
import { DEFAULT_FEATURES } from "@myblog/site/features";
import type { Snapshot } from "@myblog/site/kinds";
import { readLive } from "@myblog/site/live";
import { release } from "@myblog/site/release";
import { DEFAULT_SITE_DESIGN, DEFAULT_SITE_IDENTITY } from "@myblog/site/settings";
import { readWorking } from "@myblog/site/working";
import type { ProjectCard } from "@myblog/ui/admin/ProjectScreens";
import postgres from "postgres";
import { migrate, realRun } from "../../../scripts/db.ts";
import { createDatabase } from "./database.ts";
import {
  type ProjectPart,
  projectRoutes,
  readCards,
  type SyncAnswer,
  syncLogin,
} from "./project-cards.ts";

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
  throw new Error(`project-cards.db.test.ts: ${skipReason}`);
}

const scratch = `cards_${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dir, "../../..");
const LOGIN = "sample-person";

function urlFor(user: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${scratch}`;
  return url.toString();
}

const repo = (id: number, name: string) => ({
  id,
  name,
  private: false,
  visibility: "public",
  owner: { login: LOGIN, id: 1 },
  description: `${name} described`,
  language: "Go",
  fork: false,
  archived: false,
  topics: [],
});

const base: Snapshot[] = [
  {
    kind: "site",
    id: "site",
    data: { ...DEFAULT_SITE_IDENTITY, ...DEFAULT_SITE_DESIGN, features: DEFAULT_FEATURES },
  },
  {
    kind: "profile",
    id: "profile",
    data: { name: "Sample Person", handles: [], body: { version: 1, blocks: [] } },
  },
];

describe.skipIf(skipReason !== "")("the projects screen against the database", () => {
  let maintenance: postgres.Sql;
  let superSql: postgres.Sql;
  let owner: Connection;
  let web: Connection;
  let github: ReturnType<typeof Bun.serve>;
  let routes: Record<ProjectPart, (request: Request) => Promise<Response>>;
  let listed: object[] = [];
  let answerWith = 200;
  let gate: Promise<void> = Promise.resolve();
  let asked = 0;
  const logged: unknown[][] = [];

  beforeAll(async () => {
    maintenance = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await maintenance.unsafe(`create database ${scratch}`);
    const at = new URL(adminUrl);
    at.pathname = `/${scratch}`;
    migrate(
      {
        run: realRun,
        env: {
          DATABASE_URL_LOCAL: at.toString(),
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
    superSql = postgres(at.toString(), { max: 2, onnotice: () => {} });
    const ownerUrl = urlFor("owner_admin", passwords.owner_admin);
    owner = connect("owner_admin", { ...process.env, DATABASE_URL_OWNER_ADMIN: ownerUrl });
    web = connect("web_reader", {
      ...process.env,
      DATABASE_URL_WEB_READER: urlFor("web_reader", passwords.web_reader),
    });
    github = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch() {
        asked += 1;
        await gate;
        return Response.json(listed, { status: answerWith });
      },
    });
    routes = projectRoutes({
      database: createDatabase(() => ownerUrl),
      log: (...line) => logged.push(line),
      env: {
        ADMIN_DEPLOY_ALLOW_LOOPBACK: "1",
        ADMIN_GITHUB_API_BASE: `http://127.0.0.1:${github.port}`,
      },
    });
  }, 120_000);

  afterAll(async () => {
    github?.stop(true);
    await superSql?.end({ timeout: 1 });
    await closeAll();
    await maintenance.unsafe(`drop database if exists ${scratch} with (force)`);
    await maintenance.end({ timeout: 1 });
  });

  beforeEach(async () => {
    listed = [];
    answerWith = 200;
    gate = Promise.resolve();
    await superSql`delete from projects`;
    await superSql`delete from repositories`;
    await superSql`delete from sync_batches`;
    await superSql`delete from audit_events`;
    await superSql`delete from search_passages`;
  });

  type Answer = {
    status: string;
    version: string;
    problems: { path: string; reason: string }[];
    value: { cards: ProjectCard[] };
  };

  const request = (body: unknown, type = "application/json") =>
    new Request("http://admin.localhost:4100/projects/save/x", {
      method: "POST",
      headers: { "Content-Type": type },
      body: JSON.stringify(body),
    });

  async function send(
    part: ProjectPart,
    value: unknown,
    version: string | null = null,
    save: string = randomUUID(),
  ): Promise<Answer> {
    const response = await routes[part](request({ save, version, value }));
    return (await response.json()) as Answer;
  }

  async function add(
    slug: string,
    position: number,
    visibility: "public" | "private" | "unknown" = "public",
    hidden = true,
  ): Promise<string> {
    const [r] = await superSql<{ id: string }[]>`
      insert into repositories (github_id, owner, name, full_name, html_url, description,
        language, observed_visibility)
      values (${Math.floor(Math.random() * 1e12)}, ${LOGIN}, ${slug}, ${`${LOGIN}/${slug}`},
        ${`https://github.com/${LOGIN}/${slug}`}, ${`${slug} described`}, 'Go', ${visibility})
      returning id::text as id`;
    const [p] = await superSql<{ id: string }[]>`
      insert into projects (slug, repository_id, position, hidden)
      values (${slug}, ${r?.id ?? ""}, ${position}, ${hidden}) returning id::text as id`;
    return p?.id ?? "";
  }

  const cardOf = (cards: ProjectCard[], id: string) => {
    const found = cards.find((card) => card.id === id);
    if (!found) throw new Error(`no card ${id}`);
    return found;
  };
  const places = async () =>
    (
      await superSql<{ slug: string; position: number }[]>`
        select slug, position from projects order by position, id`
    ).map((row) => [row.slug, row.position]);
  const seen = async () =>
    (await web.sql<{ slug: string }[]>`select slug from public_projects order by slug`).map(
      (row) => row.slug,
    );
  const readable = async () =>
    (await readWorking(owner)).snapshots.filter((item) => item.kind === "project");

  const audited = async () =>
    (
      await superSql<{ detail: object }[]>`
        select detail from audit_events where action = 'project.curate' order by id`
    ).map((row) => row.detail);

  async function publish(): Promise<void> {
    const working = await readWorking(owner);
    const picked = diff([...base, ...(await readable())], await readLive(owner), working.problems);
    const released = await release(owner, picked, null);
    expect(released).toMatchObject({ ok: true });
  }

  test("the switch saves at once and every answer says where the project now stands", async () => {
    const id = await add("alpha", 1);
    expect((await readCards(owner))[0]).toMatchObject({ shown: false, state: "hidden" });

    const on = await send("show", { id, shown: true });
    expect(on.status).toBe("saved");
    expect(cardOf(on.value.cards, id)).toMatchObject({ shown: true, state: "new" });
    expect(await seen()).toEqual(["alpha"]);
    await publish();
    expect(cardOf(await readCards(owner), id).state).toBe("live");

    const off = await send("show", { id, shown: false });
    expect(cardOf(off.value.cards, id)).toMatchObject({ shown: false, state: "leaving" });
    expect(await seen()).toEqual([]);
    const [audit] = await superSql<{ n: number }[]>`
      select count(*)::int as n from audit_events where action = 'project.curate'`;
    expect(audit?.n).toBe(2);
  });

  test("switching off removes the project from search at once", async () => {
    const id = await add("alpha", 1, "public", false);
    await superSql`insert into search_passages
      (source_type, source_id, url, title, text, audience)
      values ('project', 'alpha', '/projects/alpha', 'alpha', 'quartz', 'public')`;
    await send("show", { id, shown: false });
    const [left] = await superSql<{ n: number }[]>`
      select count(*)::int as n from search_passages`;
    expect(left?.n).toBe(0);
  });

  test("a private, gone or withdrawn project cannot be switched on and is never read", async () => {
    const secret = await add("secret", 1, "private");
    const gone = await add("gone", 2, "unknown");
    const withdrawn = await add("withdrawn", 3);
    await superSql`update projects set withdrawn_at = now() where id = ${withdrawn}`;
    for (const [id, why] of [
      [secret, /private on GitHub/],
      [gone, /no longer public/],
      [withdrawn, /withdrawn/],
    ] as const) {
      const answer = await send("show", { id, shown: true });
      expect(answer.status).toBe("invalid");
      expect(answer.problems[0]?.reason).toMatch(why);
      expect((await send("show", { id, shown: false })).status).toBe("saved");
    }
    await superSql`update projects set hidden = false`;
    const cards = await readCards(owner);
    expect(cards.map((card) => [card.blocked, card.state])).toEqual([
      ["private", "hidden"],
      ["gone", "hidden"],
      ["withdrawn", "hidden"],
    ]);
    expect(await readable()).toEqual([]);
    expect(await seen()).toEqual([]);
  });

  test("a live repository that turns private is leaving, never Live", async () => {
    const id = await add("alpha", 1, "public", false);
    await publish();
    await superSql`update repositories set observed_visibility = 'private'`;
    expect(cardOf(await readCards(owner), id)).toMatchObject({
      blocked: "private",
      state: "leaving",
    });
  });

  test("a project the site cannot read says why", async () => {
    const id = await add("alpha", 1, "public", false);
    await superSql`update projects set title_override = ${"x".repeat(400)} where id = ${id}`;
    const card = cardOf(await readCards(owner), id);
    expect(card.state).toBe("unreadable");
    expect(card.problems.join(" ")).toContain("Title");
  });

  test("a new slug is accepted only when it is free", async () => {
    await add("alpha", 1);
    const beta = await add("beta", 2);
    const card = cardOf(await readCards(owner), beta);
    const answer = await send(
      "details",
      { id: beta, ...card.details, slug: "alpha" },
      card.version,
    );
    expect(answer.status).toBe("invalid");
    expect(answer.problems).toEqual([
      {
        path: "slug",
        reason: "Another project already uses this address. Choose a different one.",
      },
    ]);
    expect(await audited()).toEqual([]);
  });

  test("details are saved, stay readable and reach the release", async () => {
    const id = await add("alpha", 1, "public", false);
    const before = cardOf(await readCards(owner), id);
    await publish();
    const answer = await send(
      "details",
      {
        id,
        ...before.details,
        title: "Alpha map",
        summary: "Short",
        description: "Long",
        status: "paused",
        featured: true,
        demoUrl: "https://example.com/demo",
        links: [{ label: "Docs", url: "https://example.com/docs" }],
      },
      before.version,
    );
    expect(answer.status).toBe("saved");
    expect(cardOf(answer.value.cards, id)).toMatchObject({
      name: "Alpha map",
      summary: "Short",
      state: "edited",
      version: answer.version,
    });
    expect((await readable())[0]?.data).toMatchObject({
      title: "Alpha map",
      status: "paused",
      featured: true,
      demoUrl: "https://example.com/demo",
      links: [{ label: "Docs", url: "https://example.com/docs" }],
    });
    expect(await audited()).toEqual([{ slug: "alpha", featured: true }]);
  });

  test("an older version is a conflict, also when two saves race", async () => {
    const id = await add("alpha", 1);
    const { details, version } = cardOf(await readCards(owner), id);
    const save = (title: string) => send("details", { id, ...details, title }, version);
    const race = await Promise.all([save("one"), save("two")]);
    expect(race.map((each) => each.status).sort()).toEqual(["conflict", "saved"]);
    const late = await save("three");
    expect(late.status).toBe("conflict");
    const forced = await send("details", { id, ...details, title: "three" }, late.version);
    expect(forced.status).toBe("saved");
    expect(cardOf(await readCards(owner), id).name).toBe("three");
  });

  test("the switch and the order do not change the version the drawer holds", async () => {
    await add("alpha", 1);
    const id = await add("beta", 2);
    const { details, version } = cardOf(await readCards(owner), id);
    await send("show", { id, shown: true });
    await send("move", { id, by: -1 });
    expect((await send("details", { id, ...details, title: "Still fine" }, version)).status).toBe(
      "saved",
    );
    expect((await send("details", { id: "999", ...details }, version)).status).toBe("not_found");
  });

  test("a move changes only the two that swap, and nothing at either end", async () => {
    const a = await add("a", 1, "public", false);
    await add("b", 2, "public", false);
    const c = await add("c", 3, "public", false);
    await add("d", 4, "public", false);
    await publish();
    const stamps = async () =>
      (await superSql`select updated_at::text as at from projects order by id`).map((r) => r.at);
    const before = await stamps();

    const moved = await send("move", { id: c, by: -1 });
    expect(moved.value.cards.map((card) => [card.name, card.state])).toEqual([
      ["a", "live"],
      ["c", "edited"],
      ["b", "edited"],
      ["d", "live"],
    ]);
    const after = await stamps();
    expect(after.filter((stamp, at) => stamp !== before[at])).toHaveLength(2);

    await send("move", { id: a, by: -1 });
    expect(await places()).toEqual([
      ["a", 1],
      ["c", 2],
      ["b", 3],
      ["d", 4],
    ]);
    expect((await send("move", { id: "999", by: 1 })).status).toBe("not_found");
    expect(await audited()).toEqual([{ moved: -1 }]);
  });

  test("gaps and ties are closed, also when two moves arrive at once", async () => {
    const a = await add("a", 1);
    await add("b", 1);
    await add("c", 7);
    const d = await add("d", 7);
    await Promise.all([send("move", { id: a, by: 1 }), send("move", { id: d, by: -1 })]);
    const now = await places();
    expect(now.map(([slug]) => slug)).toEqual(["b", "a", "d", "c"]);
    const first = now[0]?.[1] as number;
    expect(now.map(([, position]) => position)).toEqual([0, 1, 2, 3].map((n) => first + n));
  });

  test("a move sent twice with one id moves once", async () => {
    await add("a", 1);
    await add("b", 2);
    const c = await add("c", 3);
    const save = randomUUID();
    await send("move", { id: c, by: -1 }, null, save);
    await send("move", { id: c, by: -1 }, null, save);
    expect((await places()).map(([slug]) => slug)).toEqual(["a", "c", "b"]);
  });

  test("only JSON is taken, so another site's form cannot post", async () => {
    const id = await add("alpha", 1);
    for (const part of ["show", "move", "details", "sync"] as const) {
      const response = await routes[part](
        request({ save: randomUUID(), version: null, value: { id, shown: true } }, "text/plain"),
      );
      expect(response.status).toBe(415);
    }
    expect(await seen()).toEqual([]);
  });

  const sync = async (login: unknown = LOGIN) => {
    const response = await routes.sync(request({ login }));
    return { status: response.status, ...((await response.json()) as SyncAnswer) };
  };

  test("a sync brings new repositories switched off and says what changed", async () => {
    await add("old", 1, "public", false);
    listed = [repo(11, "alpha"), { ...repo(12, "hush"), private: true }];
    await superSql`update repositories set owner_id = 1`;
    const done = await sync();
    expect(done.message).toBe(
      "Checked 1 repository: 1 new and switched off, 1 no longer public, 1 could not be read.",
    );
    expect(done.cards?.map((card) => [card.name, card.shown, card.blocked])).toEqual([
      ["old", true, "gone"],
      ["alpha", false, null],
    ]);
    expect(await seen()).toEqual([]);
  });

  test("a second sync is refused while one runs", async () => {
    listed = [repo(11, "alpha")];
    let open = () => {};
    gate = new Promise((done) => {
      open = done;
    });
    const before = asked;
    const first = sync();
    while (asked === before) await Bun.sleep(10);
    const second = await sync();
    expect(second.status).toBe(409);
    expect(second.message).toMatch(/already running/);
    open();
    expect((await first).ok).toBe(true);
    expect((await sync()).ok).toBe(true);
  });

  test("a sync that outlasts the pool's idle timeout keeps its lock until it ends", async () => {
    const application = `slow_${scratch}`;
    const patient = connect("owner_admin", {
      ...process.env,
      DATABASE_URL_OWNER_ADMIN: `${urlFor("owner_admin", passwords.owner_admin)}?application_name=${application}`,
    });
    expect(patient.sql.options.idle_timeout).toBe(20);
    patient.sql.options.idle_timeout = 1;
    const slow = projectRoutes({
      database: (use) => use(patient),
      log: (...line) => logged.push(line),
      env: {
        ADMIN_DEPLOY_ALLOW_LOOPBACK: "1",
        ADMIN_GITHUB_API_BASE: `http://127.0.0.1:${github.port}`,
      },
    });
    const slowSync = async () => {
      const response = await slow.sync(request({ login: LOGIN }));
      return { status: response.status, ...((await response.json()) as SyncAnswer) };
    };
    const connections = async () => {
      const [row] = await superSql<{ n: number }[]>`
        select count(*)::int as n from pg_stat_activity where application_name = ${application}`;
      return row?.n ?? 0;
    };
    const lockHolders = async () => {
      const [row] = await superSql<{ n: number }[]>`
        select count(*)::int as n from pg_locks l join pg_stat_activity a using (pid)
        where l.locktype = 'advisory' and l.objid = 4100002 and l.granted
          and a.datname = ${scratch}`;
      return row?.n ?? 0;
    };
    try {
      listed = [repo(11, "alpha")];
      let answer = () => {};
      gate = new Promise((done) => {
        answer = done;
      });
      const before = asked;
      const first = slowSync();
      while (asked === before) await Bun.sleep(10);
      const opened = await connections();
      await Bun.sleep(3_000);
      expect(await lockHolders()).toBe(1);
      expect([opened, await connections()]).toEqual([2, 1]);

      const second = await slowSync();
      expect(second).toMatchObject({
        status: 409,
        ok: false,
        message: "A sync is already running. Wait for it to finish.",
      });

      answer();
      expect(await first).toMatchObject({
        status: 200,
        ok: true,
        message: "Checked 1 repository: 1 new and switched off.",
      });
      expect((await readCards(owner)).map((card) => card.name)).toEqual(["alpha"]);
      expect(await lockHolders()).toBe(0);
      expect((await slowSync()).message).toBe("Checked 1 repository: nothing new.");
    } finally {
      await patient.close();
    }
  }, 30_000);

  test("a failed sync says what to do and repeats nothing", async () => {
    answerWith = 404;
    const failed = await sync();
    expect(failed).toMatchObject({ ok: false, message: expect.stringContaining("Check the name") });
    expect(JSON.stringify(failed)).not.toContain("127.0.0.1");
    for (const login of ["", "-x", "a/b", 7]) expect((await sync(login)).status).toBe(422);
  });

  test("the GitHub name is the configured one, else the one the last sync used", async () => {
    expect(await syncLogin(owner, {})).toBe("");
    listed = [repo(11, "alpha")];
    await sync();
    expect(await syncLogin(owner, {})).toBe(LOGIN);
    expect(await syncLogin(owner, { GITHUB_LOGIN: "other-name" })).toBe("other-name");
  });

  test("the cards are read only as the owner", async () => {
    await expect(readCards(web)).rejects.toThrow("owner_admin");
  });
});
