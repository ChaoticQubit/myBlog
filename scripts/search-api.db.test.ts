import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  databaseDeps,
  embedFromEnv,
  type SearchDeps,
  searchResponse,
} from "../apps/web/lib/search-api";
import { projectRows } from "../fixtures/projects";
import { loadEssays } from "../packages/content/src/load";
import { loadUnfinished } from "../packages/content/src/unfinished";
import { type Connection, closeAll, connect } from "../packages/db/src/client";
import { connectionEnv, migrate, realRun } from "./db";
import { type Config, runReindex } from "./reindex";

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const embedUrl = process.env.EMBED_URL ?? "";
const embedSecret = process.env.EMBED_SECRET ?? "";
const passwords = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};
const required = process.env.REQUIRE_DB === "1";
const repoRoot = join(import.meta.dir, "..");
const scratch = `searchapi_${randomBytes(6).toString("hex")}`;

function psql(statement: string): boolean {
  const result = realRun("psql", ["-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", statement], {
    env: connectionEnv(adminUrl, "postgres"),
  });
  return result.status === 0;
}

async function reachable(): Promise<string> {
  if ([adminUrl, embedUrl, embedSecret, ...Object.values(passwords)].some((v) => v === "")) {
    return "the local stack variables are not set";
  }
  if (!psql("select 1")) return "database is not reachable";
  try {
    const res = await fetch(`${embedUrl}/embed`, {
      method: "POST",
      signal: AbortSignal.timeout(5000),
    });
    return res.status === 401 ? "" : `the embed function answered ${res.status}`;
  } catch (error) {
    return `the embed function is not reachable: ${(error as Error).message}`;
  }
}

const skipReason = await reachable();
if (skipReason !== "" && required) throw new Error(`search-api.db.test.ts: ${skipReason}`);

function urlFor(user: string, password: string, database: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

type Body = {
  mode: string;
  results: { kind: string; title: string; url: string; snippet: string; date: string | null }[];
  next: string | null;
};

describe.skipIf(skipReason !== "")("/api/search against a reindexed fixture index", () => {
  let admin: Connection;
  let config: Config;
  let deps: SearchDeps;
  const priorContent = process.env.MYBLOG_CONTENT;

  const ask = async (q: string, over: Partial<SearchDeps> = {}): Promise<Body> => {
    const res = await searchResponse(
      new URL(`http://x.test/api/search?q=${encodeURIComponent(q)}`),
      { ...deps, ...over },
    );
    expect(res.status).toBe(200);
    return (await res.json()) as Body;
  };
  const urls = (body: Body) => body.results.map((r) => r.url);
  const keywordOnly = { embed: async () => null };

  beforeAll(async () => {
    expect(psql(`create database ${scratch}`)).toBe(true);
    const base = new URL(adminUrl);
    migrate(
      {
        run: realRun,
        env: {
          DATABASE_URL_LOCAL: urlFor(
            decodeURIComponent(base.username),
            decodeURIComponent(base.password),
            scratch,
          ),
          WEB_READER_PASSWORD: passwords.web_reader,
          INDEXER_PASSWORD: passwords.indexer,
          OWNER_ADMIN_PASSWORD: passwords.owner_admin,
        },
        dotenv: () => ({}),
        now: () => new Date(),
        root: repoRoot,
        log: () => {},
      },
      "local",
      "packages/db/migrations",
    );
    config = {
      target: "local",
      indexerUrl: urlFor("indexer", passwords.indexer, scratch),
      readerUrl: urlFor("web_reader", passwords.web_reader, scratch),
      embedUrl,
      embedSecret,
      rootCert: "",
    };
    admin = connect("owner_admin", {
      DATABASE_URL_OWNER_ADMIN: urlFor("owner_admin", passwords.owner_admin, scratch),
    });
    for (const row of projectRows.filter((r) => !r.hidden && !r.withdrawn)) {
      if (row.observedVisibility !== "public") continue;
      const title = row.titleOverride ?? row.repositoryName ?? row.slug;
      await admin.sql`insert into projects (slug, title_override, summary_override, description, hidden)
        values (${row.slug}, ${title}, ${row.summary}, ${row.description}, false)`;
    }
    const warm = await fetch(`${embedUrl}/embed`, {
      method: "POST",
      headers: { "x-embed-secret": embedSecret, "content-type": "application/json" },
      body: JSON.stringify({ input: ["warm up"] }),
    });
    expect(warm.status).toBe(200);
    process.env.MYBLOG_CONTENT = "fixtures";
    const result = await runReindex(config, { root: repoRoot });
    expect(result.withoutVector).toBe(0);
    const env = { MYBLOG_CONTENT: "fixtures" };
    deps = {
      searchable: {
        essays: new Set(loadEssays({ root: repoRoot, env }).published.map((e) => e.front.slug)),
        unfinished: new Set(
          loadUnfinished({ root: repoRoot, env }).published.map((e) => e.front.slug),
        ),
      },
      embed: embedFromEnv({ EMBED_URL: embedUrl, EMBED_SECRET: embedSecret }, 20_000),
      ...databaseDeps({ DATABASE_URL_WEB_READER: config.readerUrl }),
    };
  }, 300_000);

  afterAll(async () => {
    if (priorContent === undefined) delete process.env.MYBLOG_CONTENT;
    else process.env.MYBLOG_CONTENT = priorContent;
    await closeAll();
    psql(`drop database if exists ${scratch} with (force)`);
  });

  test("troupekit: the project is first, with and without the embed function", async () => {
    const hybrid = await ask("troupekit");
    expect(hybrid.mode).toBe("hybrid");
    expect(hybrid.results[0]).toMatchObject({ kind: "project", url: "/projects/troupekit" });
    const keyword = await ask("troupekit", keywordOnly);
    expect(keyword.mode).toBe("keyword");
    expect(keyword.results[0]?.url).toBe("/projects/troupekit");
  });

  test("a typo in a project name still finds it with words alone", async () => {
    const keyword = await ask("troupkit", keywordOnly);
    expect(keyword.results[0]?.url).toBe("/projects/troupekit");
  });

  test("worker killed halfway through: the restart essay is in the top three", async () => {
    const body = await ask("worker killed halfway through");
    expect(
      urls(body)
        .slice(0, 3)
        .some((u) => u.startsWith("/writing/where-does-an-agent-wake-up")),
    ).toBe(true);
  });

  test("markdown to word: MD2X is in the top three", async () => {
    const body = await ask("markdown to word");
    expect(urls(body).slice(0, 3)).toContain("/projects/md2x");
  });

  test("instgram saved links: the sift project or the saved link essay is in the top three", async () => {
    const body = await ask("instgram saved links");
    const top = urls(body).slice(0, 3);
    expect(
      top.includes("/projects/sift") ||
        top.some((u) => u.startsWith("/writing/the-second-life-of-a-saved-link")),
    ).toBe(true);
  });

  test("an unpublished draft title returns no draft, no snippet of it and no count", async () => {
    for (const mode of [{}, keywordOnly]) {
      const res = await searchResponse(
        new URL(
          `http://x.test/api/search?q=${encodeURIComponent("A sample draft that must never publish")}`,
        ),
        { ...deps, ...mode },
      );
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain("a-sample-draft-never-published");
      expect(text).not.toContain("A sample draft that must never publish");
      expect(text).not.toContain("drafts are leaking");
      expect(Object.keys(JSON.parse(text)).sort()).toEqual(["mode", "next", "results"]);
    }
  });

  test("a withdrawn essay still in the index is dropped at query time", async () => {
    const slug = "the-second-life-of-a-saved-link";
    const before = await ask("saved link", keywordOnly);
    expect(urls(before).some((u) => u.startsWith(`/writing/${slug}`))).toBe(true);
    const essays = new Set(deps.searchable.essays);
    essays.delete(slug);
    const after = await ask("saved link", {
      ...keywordOnly,
      searchable: { ...deps.searchable, essays },
    });
    expect(JSON.stringify(after)).not.toContain(slug);
  });

  test("a project hidden after the last reindex is dropped at query time", async () => {
    expect(urls(await ask("fourth sample", keywordOnly))).toContain("/projects/fourth-sample");
    await admin.sql`update projects set hidden = true where slug = 'fourth-sample'`;
    try {
      expect(JSON.stringify(await ask("fourth sample", keywordOnly))).not.toContain(
        "fourth-sample",
      );
    } finally {
      await admin.sql`update projects set hidden = false where slug = 'fourth-sample'`;
    }
  });

  test("a result carries the date of its page and a link to its heading", async () => {
    const body = await ask("worker killed halfway through");
    const essay = body.results.find((r) =>
      r.url.startsWith("/writing/where-does-an-agent-wake-up"),
    );
    expect(essay?.date).toBe("2026-12-12");
    expect(essay?.snippet.length).toBeGreaterThan(0);
  });
});
