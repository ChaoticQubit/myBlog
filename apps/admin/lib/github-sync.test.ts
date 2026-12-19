import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { type Connection, closeAll, connect, type Env } from "@myblog/db/client";
import { ProjectCurator } from "@myblog/ui/ProjectCurator";
import { renderToStaticMarkup } from "react-dom/server";
import { migrate, realRun } from "../../../scripts/db.ts";
import {
  cleanText,
  fetchRepositories,
  GithubError,
  MAX_DESCRIPTION,
  MAX_POSITION,
  nextLink,
  parseRepository,
  syncRepositories,
  uniqueSlug,
} from "./github-sync.ts";
import { curateProject, listProjects, parseFeatured } from "./projects.ts";

const LOGIN = "fixture-owner";
const OWNER_ID = 4242;

type Item = Record<string, unknown>;

function repo(id: number, name: string, extra: Item = {}): Item {
  return {
    id,
    name,
    full_name: `${LOGIN}/${name}`,
    private: false,
    visibility: "public",
    owner: { login: LOGIN, id: OWNER_ID },
    html_url: `https://github.com/${LOGIN}/${name}`,
    description: `About ${name}`,
    language: "TypeScript",
    fork: false,
    archived: false,
    topics: ["demo"],
    ...extra,
  };
}

type Reply = { status: number; headers?: Record<string, string>; body?: unknown };
let pages: Item[][] = [];
let script: Map<number, Reply[]> = new Map();
let hits: string[] = [];
let linkStyle: "users" | "id" = "users";
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const url = new URL(request.url);
    hits.push(`${url.pathname}${url.search}`);
    if (url.pathname === "/users/redirector/repos") {
      return new Response(null, { status: 302, headers: { Location: "http://127.0.0.1:1/" } });
    }
    const page = Number(url.searchParams.get("page") ?? "1");
    const queued = script.get(page)?.shift();
    if (queued) {
      return new Response(queued.body === undefined ? null : JSON.stringify(queued.body), {
        status: queued.status,
        headers: queued.headers,
      });
    }
    const items = pages[page - 1] ?? [];
    const headers: Record<string, string> = {};
    if (page < pages.length) {
      const path = linkStyle === "id" ? `/user/${OWNER_ID}/repos` : `/users/${LOGIN}/repos`;
      headers.Link = `<${server.url.origin}${path}?page=${page + 1}>; rel="next"`;
    }
    return Response.json(items, { headers });
  },
});
const base = server.url.origin;
const noSleep = async () => {};

afterAll(() => {
  server.stop(true);
});

describe("remote text", () => {
  test("control, format and separator characters are removed and long text is cut", () => {
    expect(cleanText("a\u0000b\u202Ec\u200Bd\u0007e", 50)).toBe("abcde");
    expect(cleanText("line one\nline\ttwo\u2028three", 50)).toBe("line one line two three");
    expect(cleanText("x".repeat(900), MAX_DESCRIPTION)?.length).toBe(MAX_DESCRIPTION);
    expect(cleanText("\u{1F600}".repeat(10), 3)).toBe("\u{1F600}".repeat(3));
    expect(cleanText("  \u0000  ", 10)).toBeNull();
    expect(cleanText(42, 10)).toBeNull();
  });

  test("a record that is private, foreign or badly named is dropped", () => {
    expect(parseRepository(repo(1, "ok"), LOGIN)?.fullName).toBe(`${LOGIN}/ok`);
    expect(parseRepository(repo(2, "p", { private: true }), LOGIN)).toBeNull();
    expect(parseRepository(repo(3, "p", { visibility: "private" }), LOGIN)).toBeNull();
    expect(parseRepository(repo(4, "p", { owner: { login: "someone-else" } }), LOGIN)).toBeNull();
    expect(parseRepository(repo(5, "../etc"), LOGIN)).toBeNull();
    expect(parseRepository(repo(6, "a b"), LOGIN)).toBeNull();
    expect(parseRepository(repo(0, "zero"), LOGIN)).toBeNull();
    expect(parseRepository(repo(9, "noid", { owner: { login: LOGIN } }), LOGIN)).toBeNull();
    expect(parseRepository("text", LOGIN)).toBeNull();
  });

  test("the stored url comes from owner and name, never from the remote html_url", () => {
    const record = parseRepository(repo(7, "safe", { html_url: "javascript:alert(1)" }), LOGIN);
    expect(record?.htmlUrl).toBe(`https://github.com/${LOGIN}/safe`);
  });

  test("topics keep only well formed names and stay under the cap", () => {
    const topics = ["ok", "<b>", "ok", ...Array.from({ length: 40 }, (_, i) => `t${i}`)];
    const record = parseRepository(repo(8, "topics", { topics }), LOGIN);
    expect(record?.topics.length).toBe(20);
    expect(record?.topics).not.toContain("<b>");
  });
});

describe("slugs and links", () => {
  test("a slug is lower case, hyphenated and made unique by the numeric id", () => {
    expect(uniqueSlug("Beta_Tool.js", 9, new Set())).toBe("beta-tool-js");
    expect(uniqueSlug("alpha", 10, new Set(["alpha"]))).toBe("alpha-10");
    expect(uniqueSlug("___", 11, new Set())).toBe("repo-11");
    expect(uniqueSlug("a".repeat(200), 12, new Set()).length).toBeLessThanOrEqual(80);
    expect(() => uniqueSlug("x", 0, new Set())).toThrow();
    expect(uniqueSlug("index", 21, new Set())).toBe("index-21");
    expect(uniqueSlug("Feed", 22, new Set())).toBe("feed-22");
    expect(uniqueSlug("page", 23, new Set())).toBe("page-23");
  });

  test("a taken numbered slug moves on to the next free deterministic one", () => {
    expect(uniqueSlug("index", 5, new Set(["index-5"]))).toBe("index-5-2");
    expect(uniqueSlug("index", 5, new Set(["index-5", "index-5-2"]))).toBe("index-5-3");
    expect(uniqueSlug("alpha", 7, new Set(["alpha", "alpha-7"]))).toBe("alpha-7-2");
    const long = "a".repeat(120);
    const slug = uniqueSlug(long, 9, new Set(["a".repeat(80), `${"a".repeat(59)}-9`]));
    expect(slug.length).toBeLessThanOrEqual(80);
    expect(slug.endsWith("-9-2")).toBe(true);
  });

  test("the next page is read from the Link header", () => {
    expect(nextLink('<https://x/a?page=2>; rel="next", <https://x/a?page=9>; rel="last"')).toBe(
      "https://x/a?page=2",
    );
    expect(nextLink('<https://x/a?page=1>; rel="prev"')).toBeNull();
    expect(nextLink(null)).toBeNull();
  });
});

describe("fetching from a fake GitHub", () => {
  beforeEach(() => {
    pages = [];
    script = new Map();
    hits = [];
    linkStyle = "users";
  });

  test("every page is followed and private repositories never come through", async () => {
    pages = [
      [repo(1, "one"), repo(2, "two", { private: true })],
      [repo(3, "three")],
      [repo(4, "four"), repo(1, "one")],
    ];
    const { records, skipped } = await fetchRepositories({ login: LOGIN, baseUrl: base });
    expect(records.map((r) => r.githubId)).toEqual([1, 3, 4]);
    expect(skipped).toBe(1);
    expect(hits.length).toBe(3);
  });

  test("a short rate limit is waited out and a long one fails", async () => {
    pages = [[repo(1, "one")]];
    script.set(1, [{ status: 403, headers: { "Retry-After": "2" }, body: { message: "slow" } }]);
    const waits: number[] = [];
    const ok = await fetchRepositories({
      login: LOGIN,
      baseUrl: base,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(ok.records.length).toBe(1);
    expect(waits).toEqual([2000]);
    const reset = Math.floor(Date.now() / 1000) + 3600;
    script.set(1, [
      { status: 403, headers: { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": `${reset}` } },
    ]);
    const failure = await fetchRepositories({ login: LOGIN, baseUrl: base, sleep: noSleep }).catch(
      (e: unknown) => e,
    );
    expect(failure).toBeInstanceOf(GithubError);
    expect((failure as GithubError).failure).toBe("rate_limited");
  });

  test("a server error is retried a bounded number of times", async () => {
    pages = [[repo(1, "one")]];
    script.set(1, [{ status: 502 }, { status: 503 }]);
    const ok = await fetchRepositories({ login: LOGIN, baseUrl: base, sleep: noSleep });
    expect(ok.records.length).toBe(1);
    script.set(1, [{ status: 500 }, { status: 500 }, { status: 500 }, { status: 500 }]);
    const failure = await fetchRepositories({ login: LOGIN, baseUrl: base, sleep: noSleep }).catch(
      (e: unknown) => e,
    );
    expect((failure as GithubError).failure).toBe("http");
    expect(hits.length).toBe(3 + 3);
  });

  test("a next link to another host, a redirect and a bad body are refused", async () => {
    script.set(1, [
      {
        status: 200,
        headers: { Link: '<http://127.0.0.1:1/users/fixture-owner/repos?page=2>; rel="next"' },
        body: [],
      },
    ]);
    const hostile = await fetchRepositories({ login: LOGIN, baseUrl: base }).catch(
      (e: unknown) => e,
    );
    expect((hostile as GithubError).failure).toBe("malformed");
    const redirected = await fetchRepositories({
      login: "redirector",
      baseUrl: base,
      sleep: noSleep,
      maxAttempts: 1,
    }).catch((e: unknown) => e);
    expect(redirected).toBeInstanceOf(GithubError);
    script.set(1, [{ status: 200, body: { not: "a list" } }]);
    const notList = await fetchRepositories({ login: LOGIN, baseUrl: base }).catch(
      (e: unknown) => e,
    );
    expect((notList as GithubError).failure).toBe("malformed");
    const badLogin = await fetchRepositories({ login: "../x", baseUrl: base }).catch(
      (e: unknown) => e,
    );
    expect((badLogin as GithubError).failure).toBe("malformed");
  });

  test("GitHub's numeric next links for the same owner id are followed past 100 repositories", async () => {
    const all = Array.from({ length: 250 }, (_, i) => repo(i + 1, `r${i}`));
    pages = [all.slice(0, 100), all.slice(100, 200), all.slice(200)];
    linkStyle = "id";
    const { records } = await fetchRepositories({ login: LOGIN, baseUrl: base });
    expect(records.length).toBe(250);
    expect(hits.map((h) => h.split("?")[0])).toEqual([
      `/users/${LOGIN}/repos`,
      `/user/${OWNER_ID}/repos`,
      `/user/${OWNER_ID}/repos`,
    ]);
  });

  test("a next link on any other path or owner id is refused", async () => {
    const refused = [
      `/user/${OWNER_ID + 1}/repos`,
      `/user/0${OWNER_ID}/repos`,
      "/user/abc/repos",
      `/user/${OWNER_ID}/repos/extra`,
      `/user/${OWNER_ID}/starred`,
      "/users/someone-else/repos",
      "/repositories/1300192/issues",
      `/users/${LOGIN}/repos/`,
    ];
    for (const path of refused) {
      script.set(1, [
        {
          status: 200,
          headers: { Link: `<${base}${path}?page=2>; rel="next"` },
          body: [repo(1, "one")],
        },
      ]);
      const failure = await fetchRepositories({ login: LOGIN, baseUrl: base }).catch(
        (e: unknown) => e,
      );
      expect((failure as GithubError).failure).toBe("malformed");
    }
    script.set(1, [
      {
        status: 200,
        headers: { Link: `<${base}/user/${OWNER_ID}/repos?page=2>; rel="next"` },
        body: [],
      },
    ]);
    const unpinned = await fetchRepositories({ login: LOGIN, baseUrl: base }).catch(
      (e: unknown) => e,
    );
    expect((unpinned as GithubError).failure).toBe("malformed");
  });

  test("a record whose owner id differs from page one is skipped", async () => {
    pages = [[repo(1, "one")], [repo(2, "two", { owner: { login: LOGIN, id: OWNER_ID + 1 } })]];
    const { records, skipped } = await fetchRepositories({ login: LOGIN, baseUrl: base });
    expect(records.map((r) => r.githubId)).toEqual([1]);
    expect(skipped).toBe(1);
  });

  test("an endless listing stops at the page cap", async () => {
    pages = Array.from({ length: 5 }, (_, i) => [repo(i + 1, `r${i}`)]);
    const failure = await fetchRepositories({ login: LOGIN, baseUrl: base, maxPages: 2 }).catch(
      (e: unknown) => e,
    );
    expect((failure as GithubError).failure).toBe("too_large");
  });

  test("zero attempts is a programming error", async () => {
    await expect(
      fetchRepositories({ login: LOGIN, baseUrl: base, maxAttempts: 0 }),
    ).rejects.toThrow("maxAttempts");
  });
});

describe("featured checkbox", () => {
  test("parseFeatured reads a checkbox value as a boolean and refuses anything else", () => {
    for (const on of ["on", "true"]) expect(parseFeatured(on)).toEqual({ ok: true, value: true });
    for (const off of [null, undefined, "", "false"]) {
      expect(parseFeatured(off)).toEqual({ ok: true, value: false });
    }
    for (const bad of ["yes", "1", "ON", "<b>", 1, true, {}]) {
      expect(parseFeatured(bad).ok).toBe(false);
    }
  });

  test("the curation form renders a labelled Featured on home checkbox", () => {
    const project = {
      id: 1,
      slug: "alpha",
      position: 1,
      hidden: false,
      featured: true,
      titleOverride: null,
      summaryOverride: null,
      repoName: "alpha",
      repoDescription: null,
      repoUrl: null,
      visibility: "public",
      lastVerifiedAt: null,
    };
    const html = (featured: boolean) =>
      renderToStaticMarkup(
        ProjectCurator({
          projects: [{ ...project, featured }],
          displayedTarget: "local",
          syncAction: "/projects/sync",
          curateAction: "/projects/curate",
        }),
      );
    expect(html(true)).toMatch(
      /<input[^>]*type="checkbox" name="featured" checked=""[^>]*\/><label for="[^"]+">Featured on home<\/label>/,
    );
    expect(html(false)).toMatch(
      /<input[^>]*type="checkbox" name="featured"\/><label for="[^"]+">Featured on home<\/label>/,
    );
  });
});

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const passwords = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};
const required = process.env.REQUIRE_DB === "1";

function privileged(url: string): Connection {
  return connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: url });
}

async function reachable(): Promise<string> {
  if (adminUrl === "") return "DATABASE_URL_LOCAL is not set";
  if (Object.values(passwords).some((p) => p === "")) return "role passwords are not set";
  const probe = privileged(adminUrl);
  try {
    await probe.sql`select 1`;
    return "";
  } catch (error) {
    return `database is not reachable: ${(error as Error).message}`;
  } finally {
    await probe.close();
  }
}

const skipReason = await reachable();
if (skipReason !== "") {
  const message = `github-sync.test.ts database tests skipped: ${skipReason}`;
  if (required) throw new Error(message);
  console.warn(message);
}

const scratch = `gs_${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dir, "../../..");

function urlFor(user: string, password: string, database: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

let maintenance: Connection["sql"];
let superSql: Connection["sql"];
let admin: Connection;
let web: Connection;

describe.skipIf(skipReason !== "")("sync and curation against the real database", () => {
  beforeAll(async () => {
    const superUser = decodeURIComponent(new URL(adminUrl).username);
    const superPass = decodeURIComponent(new URL(adminUrl).password);
    maintenance = privileged(adminUrl).sql;
    await maintenance.unsafe(`create database ${scratch}`);
    const scratchAdmin = urlFor(superUser, superPass, scratch);
    superSql = privileged(scratchAdmin).sql;
    migrate(
      {
        run: realRun,
        env: {
          DATABASE_URL_LOCAL: scratchAdmin,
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
    const env: Env = {
      DATABASE_URL_WEB_READER: urlFor("web_reader", passwords.web_reader, scratch),
      DATABASE_URL_OWNER_ADMIN: urlFor("owner_admin", passwords.owner_admin, scratch),
    };
    admin = connect("owner_admin", env);
    web = connect("web_reader", env);
  }, 180_000);

  afterAll(async () => {
    await closeAll();
    const cleanup = privileged(adminUrl);
    await cleanup.sql.unsafe(`drop database if exists ${scratch} with (force)`);
    await cleanup.close();
  });

  beforeEach(async () => {
    pages = [];
    script = new Map();
    hits = [];
    linkStyle = "users";
    await superSql`truncate projects, repositories, sync_batches, audit_events restart identity cascade`;
  });

  const run = (beforeSwap?: () => void) =>
    syncRepositories(admin, { login: LOGIN, baseUrl: base, sleep: noSleep, beforeSwap });

  async function counts() {
    const [r] = await superSql<{ r: number; p: number }[]>`
      select (select count(*) from repositories)::int as r, (select count(*) from projects)::int as p`;
    return r;
  }

  test("new repositories arrive hidden and private ones never arrive", async () => {
    pages = [[repo(1, "alpha"), repo(2, "beta", { private: true })], [repo(3, "gamma")]];
    const result = await run();
    expect(result).toMatchObject({ status: "complete", fetched: 2, created: 2, skipped: 1 });
    const projects = await listProjects(admin);
    expect(projects.map((p) => [p.slug, p.hidden, p.visibility])).toEqual([
      ["alpha", true, "public"],
      ["gamma", true, "public"],
    ]);
    const visible = await web.sql`select slug from public_projects`;
    expect(visible.length).toBe(0);
  });

  test("picks and descriptions survive a refresh and a rename keeps the site slug", async () => {
    pages = [[repo(1, "alpha"), repo(3, "gamma")]];
    await run();
    const [alpha, gamma] = await listProjects(admin);
    expect(
      await curateProject(admin, {
        id: gamma?.id,
        slug: "the-gamma",
        position: "1",
        hidden: undefined,
        titleOverride: "Gamma title",
        summaryOverride: "My own words",
      }),
    ).toEqual({ ok: true });
    await curateProject(admin, {
      id: alpha?.id,
      slug: "alpha",
      position: "2",
      hidden: "on",
      titleOverride: "",
      summaryOverride: "",
    });
    pages = [[repo(1, "alpha-renamed", { description: "new text" }), repo(3, "gamma")]];
    const again = await run();
    expect(again).toMatchObject({ status: "complete", created: 0 });
    const after = await listProjects(admin);
    const renamed = after.find((p) => p.repoName === "alpha-renamed");
    expect(renamed?.slug).toBe("alpha");
    expect(renamed?.repoDescription).toBe("new text");
    expect(renamed?.hidden).toBe(true);
    const kept = after.find((p) => p.slug === "the-gamma");
    expect(kept).toMatchObject({ hidden: false, position: 1, summaryOverride: "My own words" });
    expect(after.map((p) => p.slug)).toEqual(["the-gamma", "alpha"]);
    const visible = await web.sql<{ slug: string; summary: string }[]>`
      select slug, summary from public_projects`;
    expect([...visible]).toEqual([{ slug: "the-gamma", summary: "My own words" }]);
  });

  test("a failure on a later page leaves the old data and records the failed batch", async () => {
    pages = [[repo(1, "alpha")]];
    await run();
    const before = await counts();
    pages = [[repo(1, "alpha"), repo(2, "beta")], [repo(3, "gamma")]];
    script.set(2, [{ status: 500 }, { status: 500 }, { status: 500 }]);
    const result = await run();
    expect(result.status).toBe("failed");
    expect(await counts()).toEqual(before);
    const batches = await superSql`select status, error from sync_batches order by id`;
    expect(batches.map((b) => b.status)).toEqual(["complete", "failed"]);
    expect(batches[1]?.error).toContain("500");
  });

  test("a failure after staging rolls the whole swap back", async () => {
    pages = [[repo(1, "alpha")]];
    await run();
    const before = await counts();
    pages = [[repo(1, "alpha", { description: "changed" }), repo(2, "beta")]];
    const result = await run(() => {
      throw new Error("boom after staging");
    });
    expect(result).toMatchObject({ status: "failed", error: "boom after staging" });
    expect(await counts()).toEqual(before);
    const [row] = await superSql`select description from repositories where github_id = 1`;
    expect(row?.description).toBe("About alpha");
    const running = await superSql`select 1 from sync_batches where status = 'running'`;
    expect(running.length).toBe(0);
  });

  test("a repository that is no longer listed is withheld but keeps its curation", async () => {
    pages = [[repo(1, "alpha"), repo(2, "beta")]];
    await run();
    const [alpha] = await listProjects(admin);
    await curateProject(admin, {
      id: alpha?.id,
      slug: "alpha",
      position: "1",
      hidden: undefined,
      titleOverride: "Kept",
      summaryOverride: "",
    });
    expect((await web.sql`select slug from public_projects`).length).toBe(1);
    pages = [[repo(2, "beta")]];
    const result = await run();
    expect(result).toMatchObject({ status: "complete", missing: 1 });
    expect((await web.sql`select slug from public_projects`).length).toBe(0);
    const after = await listProjects(admin);
    expect(after.find((p) => p.slug === "alpha")).toMatchObject({
      titleOverride: "Kept",
      hidden: false,
      visibility: "unknown",
    });
    pages = [[repo(1, "alpha"), repo(2, "beta")]];
    await run();
    expect((await web.sql`select slug from public_projects`).length).toBe(1);
  });

  test("an empty or fully invalid listing is a failed sync that changes nothing", async () => {
    pages = [[repo(1, "alpha")]];
    await run();
    const before = await counts();
    for (const listing of [[[]], [[repo(1, "alpha", { private: true }), repo(2, "b/c")]]]) {
      pages = listing;
      const result = await run();
      expect(result.status).toBe("failed");
      expect((result as { error: string }).error).toContain("no usable public repositories");
      expect(await counts()).toEqual(before);
      const [row] = await listProjects(admin);
      expect(row?.visibility).toBe("public");
    }
    const batches = await superSql`select status from sync_batches order by id`;
    expect(batches.map((b) => b.status)).toEqual(["complete", "failed", "failed"]);
  });

  test("syncing another login never withholds the first login's repositories", async () => {
    pages = [[repo(1, "alpha")]];
    await run();
    const theirs = (id: number, name: string) =>
      repo(id, name, { owner: { login: "other-owner", id: 7 } });
    pages = [[theirs(50, "x"), theirs(51, "y")]];
    const other = await syncRepositories(admin, {
      login: "other-owner",
      baseUrl: base,
      sleep: noSleep,
    });
    expect(other).toMatchObject({ status: "complete", fetched: 2, missing: 0 });
    const visible =
      await superSql`select name from repositories where observed_visibility = 'public' order by name`;
    expect(visible.map((r) => r.name)).toEqual(["alpha", "x", "y"]);
    pages = [[theirs(50, "x")]];
    const again = await syncRepositories(admin, {
      login: "OTHER-owner",
      baseUrl: base,
      sleep: noSleep,
    });
    expect(again).toMatchObject({ status: "complete", missing: 1 });
    const left =
      await superSql`select name from repositories where observed_visibility = 'public' order by name`;
    expect(left.map((r) => r.name)).toEqual(["alpha", "x"]);
  });

  test("a renamed owner keeps its identity, so a repository dropped after the rename is withheld", async () => {
    const owned = (id: number, name: string, login: string) =>
      repo(id, name, { owner: { login, id: OWNER_ID }, full_name: `${login}/${name}` });
    pages = [[owned(1, "alpha", "old-owner"), owned(2, "beta", "old-owner")]];
    expect(
      await syncRepositories(admin, { login: "old-owner", baseUrl: base, sleep: noSleep }),
    ).toMatchObject({ status: "complete" });
    pages = [[owned(1, "alpha", "new-owner")]];
    expect(
      await syncRepositories(admin, { login: "new-owner", baseUrl: base, sleep: noSleep }),
    ).toMatchObject({ status: "complete", missing: 1 });
    const rows =
      await superSql`select name, observed_visibility as v from repositories order by name`;
    expect(rows.map((r) => [r.name, r.v])).toEqual([
      ["alpha", "public"],
      ["beta", "unknown"],
    ]);
  });

  test("rows stored before owner ids existed are matched by login once and then carry the id", async () => {
    pages = [[repo(1, "alpha"), repo(2, "beta")]];
    await run();
    await superSql`update repositories set owner_id = null`;
    pages = [[repo(1, "alpha")]];
    expect(await run()).toMatchObject({ status: "complete", missing: 1 });
    const rows = await superSql`select name, owner_id::int as oid, observed_visibility as v
      from repositories order by name`;
    expect(rows.map((r) => [r.name, r.oid, r.v])).toEqual([
      ["alpha", OWNER_ID, "public"],
      ["beta", null, "unknown"],
    ]);
  });

  test("an older listing never commits after a newer one", async () => {
    pages = [[repo(1, "alpha"), repo(2, "beta")]];
    await run();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await fetch(input, init);
      await gate;
      return response;
    }) as typeof fetch;
    const older = syncRepositories(admin, { login: LOGIN, baseUrl: base, fetch: slow });
    while (hits.length === 0) await Bun.sleep(5);
    pages = [[repo(1, "alpha")]];
    expect(await run()).toMatchObject({ status: "complete", missing: 1 });
    release();
    const result = await older;
    expect(result.status).toBe("failed");
    expect((result as { error: string }).error).toContain("newer sync");
    const rows =
      await superSql`select name, observed_visibility as v from repositories order by name`;
    expect(rows.map((r) => [r.name, r.v])).toEqual([
      ["alpha", "public"],
      ["beta", "unknown"],
    ]);
    pages = [[repo(1, "alpha"), repo(2, "beta")]];
    expect((await run()).status).toBe("complete");
  });

  test("positions given by sync stay within the curate bound", async () => {
    pages = [[repo(1, "alpha")]];
    await run();
    await superSql`update projects set position = ${MAX_POSITION}`;
    pages = [[repo(1, "alpha"), repo(2, "beta"), repo(3, "gamma")]];
    expect(await run()).toMatchObject({ status: "complete", created: 2 });
    const projects = await listProjects(admin);
    expect(projects.map((p) => p.position)).toEqual([MAX_POSITION, MAX_POSITION, MAX_POSITION]);
    const [, beta] = projects;
    expect(
      await curateProject(admin, {
        id: beta?.id,
        slug: "beta",
        position: String(beta?.position),
        hidden: "on",
        titleOverride: "",
        summaryOverride: "",
      }),
    ).toEqual({ ok: true });
  });

  test("a repository named like a reserved page gets a numbered slug and curate refuses it", async () => {
    pages = [[repo(1, "index"), repo(2, "feed"), repo(3, "page")]];
    await run();
    const projects = await listProjects(admin);
    expect(projects.map((p) => p.slug)).toEqual(["index-1", "feed-2", "page-3"]);
    for (const slug of ["index", "feed", "page"]) {
      const result = await curateProject(admin, {
        id: projects[0]?.id,
        slug,
        position: "1",
        hidden: "on",
        titleOverride: "",
        summaryOverride: "",
      });
      expect(result).toEqual({ ok: false, reason: "that slug is reserved" });
    }
  });

  test("hostile remote text is stored as capped plain text and rendered escaped", async () => {
    const hostile = `<script>alert(1)</script>\u0000<img src=x onerror=alert(2)>${"z".repeat(2000)}`;
    pages = [[repo(1, "alpha", { description: hostile, language: "<b>Evil\u202E</b>" })]];
    expect((await run()).status).toBe("complete");
    const [row] = await superSql<{ description: string; language: string }[]>`
      select description, language from repositories`;
    expect(row?.description.length).toBe(MAX_DESCRIPTION);
    expect(row?.description).not.toContain("\u0000");
    const projects = await listProjects(admin);
    const html = renderToStaticMarkup(
      ProjectCurator({
        projects,
        displayedTarget: "local",
        syncAction: "/projects/sync",
        curateAction: "/projects/curate",
        notice: "<script>x</script>",
      }),
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain('name="displayedTarget" value="local"');
  });

  test("curation saves the featured flag, audits it, and refuses a bad value", async () => {
    pages = [[repo(1, "alpha")]];
    await run();
    const [alpha] = await listProjects(admin);
    const base = {
      id: alpha?.id,
      slug: "alpha",
      position: "1",
      titleOverride: "",
      summaryOverride: "",
    };
    expect(alpha?.featured).toBe(false);
    expect(await curateProject(admin, { ...base, hidden: "", featured: "on" })).toEqual({
      ok: true,
    });
    expect((await listProjects(admin))[0]?.featured).toBe(true);
    const bad = await curateProject(admin, { ...base, hidden: "", featured: "maybe" });
    expect(bad.ok).toBe(false);
    expect((await listProjects(admin))[0]?.featured).toBe(true);
    expect(await curateProject(admin, { ...base, hidden: "" })).toEqual({ ok: true });
    expect((await listProjects(admin))[0]?.featured).toBe(false);
    const audit = await superSql`select detail from audit_events order by id desc limit 1`;
    expect(audit[0]?.detail).toMatchObject({ featured: false });
  });

  test("curation refuses a taken slug, a bad slug and a bad position, and audits a change", async () => {
    pages = [[repo(1, "alpha"), repo(2, "beta")]];
    await run();
    const [alpha, beta] = await listProjects(admin);
    const base = { hidden: "on", titleOverride: "", summaryOverride: "" };
    const taken = await curateProject(admin, {
      ...base,
      id: beta?.id,
      slug: "alpha",
      position: "5",
    });
    expect(taken.ok).toBe(false);
    for (const slug of ["Has Space", "-x", "", "x".repeat(81)]) {
      expect((await curateProject(admin, { ...base, id: alpha?.id, slug, position: "1" })).ok).toBe(
        false,
      );
    }
    for (const position of ["-1", "1.5", "99999", "abc", undefined]) {
      expect(
        (await curateProject(admin, { ...base, id: alpha?.id, slug: "alpha", position })).ok,
      ).toBe(false);
    }
    expect((await curateProject(admin, { ...base, id: 9999, slug: "z", position: "1" })).ok).toBe(
      false,
    );
    expect(
      (await curateProject(admin, { ...base, id: alpha?.id, slug: "alpha-two", position: "3" })).ok,
    ).toBe(true);
    const audit = await superSql`select action, subject_id from audit_events`;
    expect(audit.length).toBe(1);
    expect(audit[0]?.action).toBe("project.curate");
  });

  test("sync and curation refuse a connection that is not owner_admin", async () => {
    await expect(syncRepositories(web, { login: LOGIN, baseUrl: base })).rejects.toThrow(
      "owner_admin",
    );
    await expect(listProjects(web)).rejects.toThrow("owner_admin");
  });
});
