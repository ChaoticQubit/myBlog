import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Connection, closeAll, connect } from "../packages/db/src/client";
import { EMBED_DIMENSIONS, EmbedError } from "../packages/search/src/embed";
import { connectionEnv, migrate, realRun } from "./db";
import {
  type Config,
  contentOfCommit,
  fetchProdCommit,
  loadPublic,
  makeProdReindex,
  parseArgs,
  ReindexError,
  resolveConfig,
  runReindex,
} from "./reindex";

const REMOTE_DB = "postgres://indexer:pw@aws-0.pooler.supabase.com:6543/postgres";
const REMOTE_READER = "postgres://web_reader:pw@aws-0.pooler.supabase.com:6543/postgres";
const LOCAL_ENV = {
  DATABASE_URL_INDEXER: "postgres://indexer:pw@db:5432/postgres",
  DATABASE_URL_WEB_READER: "postgres://web_reader:pw@db:5432/postgres",
  EMBED_URL: "http://functions:9000",
  EMBED_SECRET: "secret",
};
const PROD_ENV = {
  PROD_INDEXER_URL: REMOTE_DB,
  PROD_WEB_READER_URL: REMOTE_READER,
  PROD_EMBED_URL: "https://ref.supabase.co/functions/v1",
  PROD_EMBED_SECRET: "secret",
};

describe("target resolution", () => {
  test("parseArgs takes exactly one target and nothing else", () => {
    expect(parseArgs(["--target", "local"])).toEqual({ target: "local" });
    expect(parseArgs(["--target=prod"])).toEqual({ target: "prod" });
    for (const bad of [
      [],
      ["--target"],
      ["--target", "staging"],
      ["local"],
      ["--target", "prod", "x"],
      ["--dry-run"],
    ]) {
      expect(() => parseArgs(bad)).toThrow(ReindexError);
    }
  });

  test("local reads the environment and refuses remote hosts", () => {
    expect(resolveConfig("local", LOCAL_ENV).target).toBe("local");
    expect(resolveConfig("local", { ...LOCAL_ENV, PGSSLROOTCERT: "/ca.pem" }).rootCert).toBe(
      "/ca.pem",
    );
    expect(resolveConfig("prod", { PGSSLROOTCERT: "/ca.pem" }, () => PROD_ENV).rootCert).toBe(
      "/ca.pem",
    );
    expect(() => resolveConfig("local", { ...LOCAL_ENV, DATABASE_URL_INDEXER: REMOTE_DB })).toThrow(
      "local host",
    );
    expect(() =>
      resolveConfig("local", { ...LOCAL_ENV, EMBED_URL: "https://x.example.com" }),
    ).toThrow("local host");
    expect(() => resolveConfig("local", { ...LOCAL_ENV, EMBED_SECRET: "" })).toThrow(
      "EMBED_SECRET",
    );
    expect(() => resolveConfig("local", PROD_ENV)).toThrow();
  });

  test("prod reads .env only, refuses local hosts and a plain http embed url", () => {
    expect(resolveConfig("prod", {}, () => PROD_ENV).target).toBe("prod");
    expect(() => resolveConfig("prod", PROD_ENV)).toThrow(".env");
    expect(() => resolveConfig("prod", LOCAL_ENV)).toThrow(".env");
    expect(() =>
      resolveConfig("prod", {}, () => ({
        ...PROD_ENV,
        PROD_INDEXER_URL: LOCAL_ENV.DATABASE_URL_INDEXER,
      })),
    ).toThrow("must not point at a local host");
    expect(() =>
      resolveConfig("prod", {}, () => ({ ...PROD_ENV, PROD_EMBED_URL: "http://ref.example.com" })),
    ).toThrow("https");
  });
});

const ESSAY = (slug: string, status: string, body: string, extra = "") =>
  `---\ntitle: "Essay ${slug}"\nslug: ${slug}\nsummary: "Summary of ${slug}."\nstatus: ${status}\ndate: 2026-03-04\n${extra}---\n\n${body}\n`;

describe("the publish hook", () => {
  const commit = "a".repeat(40);
  const ok = { generation: 1, passages: 1, reused: 0, embedded: 1, withoutVector: 0 };

  test("indexes the pushed commit on prod with the .env credentials and nothing else", async () => {
    const calls: { target: string; commit?: string; root: string }[] = [];
    const hook = makeProdReindex({
      root: "/repo",
      dotenv: () => PROD_ENV,
      run: async (config, options) => {
        calls.push({
          target: config.target,
          root: options.root,
          ...(options.commit ? { commit: options.commit } : {}),
        });
        return ok;
      },
    });
    await hook({ commit, changed: ["content/writing/a.md"] });
    expect(calls).toEqual([{ target: "prod", root: "/repo", commit }]);
  });

  test("bad input and missing credentials stop it before any run", async () => {
    let ran = 0;
    const run = async () => {
      ran++;
      return ok;
    };
    const bare = makeProdReindex({ root: "/repo", dotenv: () => ({}), run });
    await expect(bare({ commit, changed: ["content/writing/a.md"] })).rejects.toThrow(
      "PROD_INDEXER_URL",
    );
    await expect(bare({ commit: "abc", changed: ["x"] })).rejects.toThrow();
    await expect(bare({ commit, changed: [] })).rejects.toThrow();
    expect(ran).toBe(0);
  });

  test("an index swapped without vectors fails the hook so the owner hears of it", async () => {
    const hook = makeProdReindex({
      root: "/repo",
      dotenv: () => PROD_ENV,
      run: async () => ({
        ...ok,
        embedded: 0,
        withoutVector: 1,
        failure: "the embed request failed (TimeoutError)",
      }),
    });
    await expect(hook({ commit, changed: ["content/writing/a.md"] })).rejects.toThrow(
      "without vectors",
    );
  });
});

function put(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

describe("content of a commit", () => {
  test("unpacks only content/ of the named commit", () => {
    const repo = mkdtempSync(join(tmpdir(), "reindex-git-"));
    try {
      const git = (...args: string[]) => {
        const r = Bun.spawnSync(["git", ...args], { cwd: repo });
        expect(r.exitCode).toBe(0);
        return r.stdout.toString().trim();
      };
      git("init", "-q");
      git("config", "user.email", "t@invalid");
      git("config", "user.name", "t");
      put(repo, "content/writing/a.md", "one");
      put(repo, "src/other.ts", "x");
      git("add", "-A");
      git("commit", "-q", "-m", "first");
      const first = git("rev-parse", "HEAD");
      put(repo, "content/writing/a.md", "two");
      git("commit", "-aq", "-m", "second");
      const dir = contentOfCommit(repo, first);
      try {
        expect(Bun.file(join(dir, "content/writing/a.md")).text()).resolves.toBe("one");
        expect(Bun.file(join(dir, "src/other.ts")).exists()).resolves.toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      expect(() => contentOfCommit(repo, "abc")).toThrow();
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("prod content", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const tree = (files: Record<string, string>): string => {
    const dir = mkdtempSync(join(tmpdir(), "reindex-prod-"));
    dirs.push(dir);
    for (const [path, text] of Object.entries(files)) put(dir, path, text);
    return dir;
  };
  const sample = {
    "fixtures/essays/sample.md": ESSAY("sample", "published", "Sample fixture text."),
    "fixtures/unfinished/sample.md":
      "---\ntitle: S\nslug: sample\nquestion: Sample?\nstatus: paused\nlast_touched: 2026-01-02\npublished: true\n---\n\nSample.\n",
    "fixtures/resume.yaml":
      "name: Sample Person\nupdated: 2026-01-15\nentries:\n  - kind: skill\n    title: Sample skill\n",
  };

  test("reads the committed content and ignores fixtures beside it", () => {
    const root = tree({
      ...sample,
      "content/writing/real.md": ESSAY("real", "published", "Real text."),
      "content/unfinished/real.md":
        "---\ntitle: R\nslug: real\nquestion: Real?\nstatus: paused\nlast_touched: 2026-01-02\npublished: true\n---\n\nReal.\n",
      "content/resume.yaml":
        "name: Real Person\nupdated: 2026-01-15\nentries:\n  - kind: skill\n    title: Real skill\n",
    });
    const found = loadPublic(root, "prod", []);
    expect(found.essays.map((e) => e.front.slug)).toEqual(["real"]);
    expect(found.unfinished.map((e) => e.front.slug)).toEqual(["real"]);
    expect(found.resume?.origin).toBe("content");
  });

  test("empty or missing folders give nothing, never fixture text", () => {
    for (const root of [tree(sample), tree({ ...sample, "content/writing/.keep": "" })]) {
      const found = loadPublic(root, "prod", []);
      expect(found.essays).toEqual([]);
      expect(found.unfinished).toEqual([]);
      expect(found.resume).toBeUndefined();
    }
  });

  test("a commit with no content/ unpacks to an empty tree and indexes nothing", () => {
    const repo = tree({ "src/a.ts": "x" });
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(["git", ...args], { cwd: repo });
      expect(r.exitCode).toBe(0);
      return r.stdout.toString().trim();
    };
    git("init", "-q");
    git("config", "user.email", "t@invalid");
    git("config", "user.name", "t");
    git("add", "-A");
    git("commit", "-q", "-m", "no content");
    const dir = contentOfCommit(repo, git("rev-parse", "HEAD"));
    dirs.push(dir);
    const found = loadPublic(dir, "prod", []);
    expect([found.essays, found.unfinished, found.resume]).toEqual([[], [], undefined]);
  });

  test("fetchProdCommit follows the remote's prod branch, not a stale local ref", () => {
    const bare = tree({});
    const git = (cwd: string, ...args: string[]) => {
      const r = Bun.spawnSync(["git", ...args], { cwd });
      expect(r.exitCode).toBe(0);
      return r.stdout.toString().trim();
    };
    git(bare, "init", "-q", "--bare", "-b", "prod");
    const first = tree({});
    git(first, "init", "-q", "-b", "prod");
    git(first, "config", "user.email", "t@invalid");
    git(first, "config", "user.name", "t");
    git(first, "remote", "add", "origin", bare);
    put(first, "content/writing/a.md", "one");
    git(first, "add", "-A");
    git(first, "commit", "-q", "-m", "one");
    git(first, "push", "-q", "origin", "prod");
    const work = tree({});
    git(work, "init", "-q");
    git(work, "remote", "add", "origin", bare);
    const before = fetchProdCommit(work);
    expect(before).toBe(git(first, "rev-parse", "HEAD"));
    put(first, "content/writing/a.md", "two");
    git(first, "commit", "-aq", "-m", "two");
    git(first, "push", "-q", "origin", "prod");
    expect(fetchProdCommit(work)).toBe(git(first, "rev-parse", "HEAD"));
    expect(() => fetchProdCommit(work, "nowhere")).toThrow();
  });
});

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const embedUrl = process.env.EMBED_URL ?? "";
const embedSecret = process.env.EMBED_SECRET ?? "";
const passwords = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};
const required = process.env.REQUIRE_DB === "1";

function psql(statement: string): { ok: boolean; message: string } {
  const result = realRun("psql", ["-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", statement], {
    env: connectionEnv(adminUrl, "postgres"),
  });
  return { ok: result.status === 0, message: result.stderr.trim() };
}

async function reachable(): Promise<string> {
  if ([adminUrl, embedUrl, embedSecret, ...Object.values(passwords)].some((v) => v === "")) {
    return "the local stack variables are not set";
  }
  const probe = psql("select 1");
  if (!probe.ok) return `database is not reachable: ${probe.message}`;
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
if (skipReason !== "" && required) throw new Error(`reindex.test.ts: ${skipReason}`);

const scratch = `reindex_${randomBytes(6).toString("hex")}`;
const repoRoot = join(import.meta.dir, "..");

function urlFor(user: string, password: string, database: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

describe.skipIf(skipReason !== "")("reindex against the local stack", () => {
  let indexer: Connection;
  let reader: Connection;
  let admin: Connection;
  let config: Config;
  const dirs: string[] = [];

  const tree = (files: Record<string, string>): string => {
    const dir = mkdtempSync(join(tmpdir(), "reindex-tree-"));
    dirs.push(dir);
    for (const [path, text] of Object.entries(files)) put(dir, path, text);
    return dir;
  };

  const rows = async () =>
    indexer.sql`select source_type, source_id, revision, anchor, url, title, text, embedding::text as embedding,
      embedding_version, audience, valid, published_on::text as published_on
      from search_passages order by source_type, source_id, anchor`;

  beforeAll(async () => {
    expect(psql(`create database ${scratch}`).ok).toBe(true);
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
    indexer = connect("indexer", { DATABASE_URL_INDEXER: config.indexerUrl });
    reader = connect("web_reader", { DATABASE_URL_WEB_READER: config.readerUrl });
    admin = connect("owner_admin", {
      DATABASE_URL_OWNER_ADMIN: urlFor("owner_admin", passwords.owner_admin, scratch),
    });
    await admin.sql`insert into projects (slug, title_override, summary_override, description, hidden)
      values ('shown-project', 'Shown project', 'A shown summary.', 'Shown description.', false),
             ('hidden-project', 'Hidden project', 'SENTINEL_HIDDEN_PROJECT', 'SENTINEL_HIDDEN_PROJECT', true)`;
    const warm = await fetch(`${embedUrl}/embed`, {
      method: "POST",
      headers: { "x-embed-secret": embedSecret, "content-type": "application/json" },
      body: JSON.stringify({ input: ["warm up"] }),
    });
    expect(warm.status).toBe(200);
  }, 240_000);

  afterAll(async () => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    await closeAll();
    psql(`drop database if exists ${scratch} with (force)`);
  });

  test("indexes public text only, with vectors, and a draft, a withdrawn essay and a hidden project leave no trace", async () => {
    const root = tree({
      "content/writing/pub.md": ESSAY("pub", "published", "Public body about quiet harbours."),
      "content/writing/dra.md": ESSAY("dra", "draft", "SENTINEL_DRAFT_BODY"),
      "content/writing/wit.md": ESSAY("wit", "withdrawn", "SENTINEL_WITHDRAWN_BODY"),
      "content/unfinished/hid.md":
        "---\ntitle: Hid\nslug: hid\nquestion: SENTINEL_HIDDEN_NOTE\nstatus: paused\nlast_touched: 2026-01-02\npublished: false\n---\n\nSENTINEL_HIDDEN_NOTE\n",
    });
    const result = await runReindex(config, { root });
    const all = await rows();
    expect(result.passages).toBe(all.length);
    expect(result.withoutVector).toBe(0);
    expect(JSON.stringify(all)).not.toContain("SENTINEL");
    expect([...new Set(all.map((r) => r.source_id))].sort()).toEqual(["pub", "shown-project"]);
    for (const row of all) {
      expect(row.audience).toBe("public");
      expect(row.valid).toBe(true);
      expect(row.embedding_version).toBe("gte-small");
      expect(String(row.embedding).split(",").length).toBe(EMBED_DIMENSIONS);
    }
    const pub = all.find((r) => r.source_id === "pub");
    expect(pub?.published_on).toBe("2026-03-04");
    const seen =
      await reader.sql`select source_id, method from search_passages_query('harbours', null, 10)`;
    expect(seen.map((r) => r.source_id)).toContain("pub");
    expect(JSON.stringify(await reader.sql`select * from public_search_passages`)).not.toContain(
      "SENTINEL",
    );
  }, 120_000);

  test("reindexing twice gives identical rows and the second run embeds nothing", async () => {
    const root = tree({
      "content/writing/twice.md": ESSAY("twice", "published", "Stable body.\n\n## Part\n\nMore."),
    });
    const first = await runReindex(config, { root });
    const snapshot = JSON.stringify(await rows());
    let calls = 0;
    const second = await runReindex(config, {
      root,
      embed: async (...args) => {
        calls++;
        return (await import("../packages/search/src/embed")).embedAll(...args);
      },
    });
    expect(calls).toBe(0);
    expect(second.generation).toBe(first.generation + 1);
    expect(second.reused).toBe(second.passages);
    expect(JSON.stringify(await rows())).toBe(snapshot);
    const generations = await indexer.sql`select distinct generation from search_passages`;
    expect(generations.map((g) => g.generation)).toEqual([second.generation]);
  }, 120_000);

  test("a withdrawn essay's passages are gone after the swap, even while embeddings are down", async () => {
    const root = tree({
      "content/writing/keep.md": ESSAY("keep", "published", "Keeper text."),
      "content/writing/gone.md": ESSAY(
        "gone",
        "published",
        "Unique zebra paragraph.\n\n## Deep\n\nMore zebra.",
      ),
    });
    await runReindex(config, { root });
    expect((await rows()).some((r) => r.source_id === "gone")).toBe(true);
    expect(
      (await reader.sql`select 1 from search_passages_query('zebra', null, 5)`).length,
    ).toBeGreaterThan(0);

    put(root, "content/writing/gone.md", ESSAY("gone", "withdrawn", "Unique zebra paragraph."));
    put(root, "content/writing/keep.md", ESSAY("keep", "published", "Keeper text, edited."));
    const down = await runReindex(config, {
      root,
      embed: async () => {
        throw new EmbedError("embed is down");
      },
    });
    expect(down.failure).toBe("embed is down");
    expect(down.withoutVector).toBeGreaterThan(0);
    const after = await rows();
    expect(after.some((r) => r.source_id === "gone")).toBe(false);
    const kept = after.filter((r) => r.source_id === "keep");
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.every((r) => r.embedding === null && r.embedding_version === null)).toBe(true);
    expect((await reader.sql`select 1 from search_passages_query('zebra', null, 5)`).length).toBe(
      0,
    );
    expect(
      (await reader.sql`select 1 from public_search_passages where text ilike '%zebra%'`).length,
    ).toBe(0);
  }, 120_000);

  test("an edited essay replaces its old text and keeps the vectors of unchanged passages", async () => {
    const root = tree({
      "content/writing/ed.md": ESSAY("ed", "published", "First text.\n\n## Keep\n\nSame always."),
    });
    await runReindex(config, { root });
    put(
      root,
      "content/writing/ed.md",
      ESSAY("ed", "published", "Second text.\n\n## Keep\n\nSame always."),
    );
    const result = await runReindex(config, { root });
    expect(result.embedded).toBeGreaterThan(0);
    const texts = JSON.stringify(await rows());
    expect(texts).toContain("Second text.");
    expect(texts).not.toContain("First text.");
  }, 120_000);

  test("a run that finds the index swapped meanwhile stops and changes nothing", async () => {
    const root = tree({ "content/writing/race.md": ESSAY("race", "published", "Race body.") });
    await runReindex(config, { root });
    put(root, "content/writing/race.md", ESSAY("race", "published", "Race body changed."));
    const before = JSON.stringify(await rows());
    const error = await runReindex(config, {
      root,
      embed: async (texts, options) => {
        await indexer.sql`update search_passages set generation = generation + 1`;
        return (await import("../packages/search/src/embed")).embedAll(texts, options);
      },
    }).catch((e) => e);
    expect(error).toBeInstanceOf(ReindexError);
    expect(JSON.stringify(await rows())).toBe(before);
  }, 120_000);

  test("kinds this indexer does not produce survive a reindex and never count as its generation", async () => {
    await indexer.sql`insert into search_passages (source_type, source_id, url, title, text, audience, generation)
      values ('page', 'about', '/about', 'About', 'Owner approved page text.', 'public', 99)`;
    const root = tree({ "content/writing/solo.md": ESSAY("solo", "published", "Solo body.") });
    const result = await runReindex(config, { root });
    expect(result.generation).toBeLessThan(99);
    const kept =
      await indexer.sql`select generation from search_passages where source_type = 'page'`;
    expect(kept.map((r) => r.generation)).toEqual([99]);
    await indexer.sql`delete from search_passages where source_type = 'page'`;
  }, 120_000);

  test("a wrong vector count and an unknown target trip their assertions and change nothing", async () => {
    const root = tree({ "content/writing/trip.md": ESSAY("trip", "published", "Trip body.") });
    await runReindex(config, { root });
    put(root, "content/writing/trip.md", ESSAY("trip", "published", "Trip body changed."));
    const before = JSON.stringify(await rows());
    await expect(runReindex(config, { root, embed: async () => [] })).rejects.toThrow("one vector");
    await expect(runReindex({ ...config, target: "staging" as never }, { root })).rejects.toThrow(
      "unknown reindex target",
    );
    expect(JSON.stringify(await rows())).toBe(before);
  }, 120_000);

  test("the indexer cannot read the projects table, so project text comes through the public view", async () => {
    await expect(indexer.sql`select * from projects`).rejects.toThrow();
  });
});
