import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { AssertionError } from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import postgres from "postgres";
import { migrate, realRun } from "../../../scripts/db.ts";
import { EMBED_DIMENSIONS, EMBED_VERSION, EmbedError } from "../../search/src/embed";
import { DEFAULT_FEATURES, type Features } from "./features";
import type { ItemData, ItemKind } from "./kinds";
import { type Embed, embedPassages, storePassages } from "./passage-store";

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const passwords = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};
type Role = keyof typeof passwords;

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
if (skipReason !== "") {
  const message = `passage-store.db.test.ts skipped: ${skipReason}. Start the stack and run bun run test:db.`;
  if (process.env.REQUIRE_DB === "1") throw new Error(message);
  console.warn(message);
}

const root = join(import.meta.dir, "../../..");
const scratch = `passages_${randomBytes(6).toString("hex")}`;

function urlFor(role?: Role): string {
  const url = new URL(adminUrl);
  if (role !== undefined) {
    url.username = role;
    url.password = passwords[role];
  }
  url.pathname = `/${scratch}`;
  return url.toString();
}

const open = (url: string) => postgres(url, { max: 1, onnotice: () => {} });

let maintenance: postgres.Sql;
let superSql: postgres.Sql;
let admin: postgres.Sql;
let other: postgres.Sql;
let web: postgres.Sql;
let indexer: postgres.Sql;

const vec = (index: number): number[] =>
  Array.from({ length: EMBED_DIMENSIONS }, (_, at) => (at === index ? 1 : 0));
const literal = (vector: number[]) => `[${vector.join(",")}]`;
const settings = { url: "http://embed.invalid", secret: "s" };
const down: Embed = async () => {
  throw new EmbedError("the embed function answered 503");
};
const topicOf = (input: string): number => {
  if (input.includes("run identity")) return 1;
  if (input.includes("second process")) return 2;
  return input.startsWith("Troupekit") ? 0 : 7;
};
const fake: Embed = async (texts) => texts.map((input) => vec(topicOf(input)));

async function code(run: PromiseLike<unknown>): Promise<string> {
  try {
    await run;
    return "ok";
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

const doc = (value: string) => ({
  version: 1,
  blocks: [{ id: "p", type: "paragraph", content: [{ type: "text", text: value }] }],
});

const article = (slug: string, title: string, body: string): ItemData["article"] =>
  ({
    state: "published",
    slug,
    previousSlugs: [],
    title,
    summary: "A summary.",
    tags: [],
    publishedOn: "2026-10-01",
    body: doc(body),
    notes: [],
    sources: [],
    updates: [],
    session: {},
    share: { noindex: false },
    projects: [],
  }) as unknown as ItemData["article"];

const project = (slug: string, title: string, summary: string) => ({
  slug,
  title,
  summary,
  status: "active",
  order: 0,
  featured: false,
  topics: [],
  links: [],
});

const site = (features: Partial<Features> = {}) => ({
  name: "A site",
  origin: "https://example.com",
  language: "en",
  features: { ...DEFAULT_FEATURES, chat: true, unfinished: true, ...features },
  templateId: "margin-notes",
  accent: "#f19a7e",
  colorMode: "dark",
  chatOpener: "Ask.",
});

async function put(kind: ItemKind, item: string, data: unknown): Promise<string> {
  const [row] = await admin`
    select snapshot_put(${kind}, ${item}, ${admin.json(data as postgres.JSONValue)}) as hash`;
  return row?.hash as string;
}

type Change = { kind: ItemKind; id: string; after: string | null };

async function prepare(sql: postgres.ISql, changes: readonly Change[]): Promise<string> {
  const [release] = await sql`insert into releases default values returning id`;
  for (const change of changes) {
    const [live] = await sql`
      select hash from live_items where kind = ${change.kind} and item_id = ${change.id}`;
    await sql`insert into release_items (release_id, kind, item_id, before_hash, after_hash)
      values (${release?.id}, ${change.kind}, ${change.id}, ${live?.hash ?? null}, ${change.after})`;
  }
  return release?.id as string;
}

async function publish(...changes: Change[]): Promise<void> {
  await admin.begin(async (tx) => {
    const release = await prepare(tx, changes);
    await tx`select apply_release(${release})`;
  });
}

async function live(kind: ItemKind, item: string, data: unknown): Promise<string> {
  const hash = await put(kind, item, data);
  await admin.begin(async (tx) => {
    await storePassages(tx, [hash]);
    const release = await prepare(tx, [{ kind, id: item, after: hash }]);
    await tx`select apply_release(${release})`;
  });
  return hash;
}

const remove = (kind: ItemKind, item: string) => publish({ kind, id: item, after: null });

type Fn = "search_live_passages" | "chat_live_passages";

const ask = async (
  fn: Fn,
  query: string | null,
  vector: number[] | null = null,
  limit: number | null = 50,
  sql: postgres.ISql = web,
) => [
  ...(await sql.unsafe(`select * from ${fn}($1, $2, $3)`, [
    query,
    vector === null ? null : literal(vector),
    limit,
  ])),
];

const found = async (query: string, fn: Fn = "search_live_passages") =>
  [...new Set((await ask(fn, query)).map((row) => row.source_id as string))].sort();

const everywhere = async (query: string) => [
  ...(await found(query)),
  ...(await found(query, "chat_live_passages")),
];

describe.skipIf(skipReason !== "")("live passages against the database", () => {
  beforeAll(async () => {
    maintenance = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await maintenance.unsafe(`create database ${scratch}`);
    migrate(
      {
        run: realRun,
        env: {
          DATABASE_URL_LOCAL: urlFor(),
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
    superSql = open(urlFor());
    admin = open(urlFor("owner_admin"));
    other = open(urlFor("owner_admin"));
    web = open(urlFor("web_reader"));
    indexer = open(urlFor("indexer"));
    await live("site", "site", site());
  }, 120_000);

  afterAll(async () => {
    for (const sql of [admin, other, web, indexer, superSql]) await sql?.end({ timeout: 5 });
    await maintenance?.unsafe(`drop database if exists ${scratch} with (force)`);
    await maintenance?.end({ timeout: 5 });
  });

  test("a stored passage answers only once its snapshot is live, without vectors", async () => {
    const hash = await put("article", "a1", article("kestrel", "Kestrel", "kestrelword here."));
    expect(await storePassages(admin, [hash, hash])).toEqual({ stored: 1, unreadable: [] });
    expect(await everywhere("kestrelword")).toEqual([]);
    await publish({ kind: "article", id: "a1", after: hash });
    expect(await everywhere("kestrelword")).toEqual(["kestrel", "kestrel"]);
    expect(await storePassages(admin, [hash])).toEqual({ stored: 0, unreadable: [] });
    const [row] = await ask("chat_live_passages", "kestrelword");
    expect(row?.hash).toBe(hash);
  });

  test("replace, rollback and removal change the answers in the releasing transaction", async () => {
    const one = await live("article", "a2", article("osprey", "Osprey", "quillfeather text."));
    const two = await put("article", "a2", article("osprey", "Osprey", "marblestone text."));
    await storePassages(admin, [two]);
    const step = async (after: string | null, seen: string[], unseen: string[]) => {
      await superSql.begin(async (tx) => {
        const release = await prepare(tx, [{ kind: "article", id: "a2", after }]);
        await tx`select apply_release(${release})`;
        for (const word of seen) {
          expect((await ask("search_live_passages", word, null, 50, tx)).length).toBeGreaterThan(0);
        }
        for (const word of unseen) {
          expect(await ask("search_live_passages", word, null, 50, tx)).toEqual([]);
        }
        for (const word of seen) expect(await found(word)).toEqual([]);
      });
      for (const word of seen) expect(await found(word)).toEqual(["osprey"]);
      for (const word of unseen) expect(await found(word)).toEqual([]);
    };
    await step(two, ["marblestone"], ["quillfeather"]);
    await step(one, ["quillfeather"], ["marblestone"]);
    await step(null, [], ["quillfeather", "marblestone"]);
  });

  test("a fact stops at effectiveTo and starts at effectiveFrom with no release", async () => {
    const soon = (ms: number) => new Date(Date.now() + ms).toISOString();
    await live("fact", "1", { label: "Ends", body: "gannetfact", effectiveTo: soon(1500) });
    await live("fact", "2", { label: "Starts", body: "plovefact", effectiveFrom: soon(1500) });
    await live("fact", "3", { label: "Gone", body: "ternfact", effectiveTo: soon(-1000) });
    expect(await found("gannetfact", "chat_live_passages")).toEqual(["1"]);
    expect(await found("plovefact", "chat_live_passages")).toEqual([]);
    expect(await found("ternfact", "chat_live_passages")).toEqual([]);
    await Bun.sleep(1800);
    expect(await found("gannetfact", "chat_live_passages")).toEqual([]);
    expect(await found("plovefact", "chat_live_passages")).toEqual(["2"]);
  });

  test("public search never returns a fact", async () => {
    await live("fact", "4", { label: "Chat only", body: "zeppelinfact" });
    expect(await found("zeppelinfact", "chat_live_passages")).toEqual(["4"]);
    expect(await found("zeppelinfact")).toEqual([]);
  });

  test("a feature switched off takes its passages out at once, and on brings them back", async () => {
    await live("article", "f1", article("f-writing", "F", "cormorant"));
    await live("project", "f2", project("f-projects", "F", "cormorant"));
    await live("unfinished", "f3", {
      slug: "f-unfinished",
      title: "F",
      question: "cormorant",
      status: "paused",
      lastTouched: "2026-09-01",
      evidence: [],
      body: doc("x"),
    });
    await live("shelf", "f4", { kind: "book", title: "cormorant", order: 0 });
    await live("resume", "f5", {
      kind: "role",
      title: "cormorant",
      evidence: [],
      order: 0,
      updatedOn: "2026-10-01",
    });
    await live("fact", "f6", { label: "F", body: "cormorant" });
    await live("page", "privacy", { slug: "privacy", title: "Privacy", body: doc("cormorant") });
    const all = ["f-projects", "f-unfinished", "f-writing", "f4", "f6", "privacy", "resume"];
    expect(await found("cormorant", "chat_live_passages")).toEqual(all);

    const owner: [keyof Features, string][] = [
      ["writing", "f-writing"],
      ["projects", "f-projects"],
      ["unfinished", "f-unfinished"],
      ["shelf", "f4"],
      ["resume", "resume"],
      ["chat", "f6"],
    ];
    for (const [feature, gone] of owner) {
      await live("site", "site", site({ [feature]: false }));
      expect(await found("cormorant", "chat_live_passages")).toEqual(all.filter((s) => s !== gone));
    }
    await live("site", "site", site());
    expect(await found("cormorant", "chat_live_passages")).toEqual(all);

    await remove("site", "site");
    expect(await everywhere("cormorant")).toEqual([]);
    await live("site", "site", site());
  });

  test("web_reader cannot reach a passage that is not live by any path", async () => {
    const hidden = await put("article", "h1", article("hidden", "Secretbird", "secretbird body"));
    await storePassages(admin, [hidden]);
    await embedPassages(admin, { ...settings, embed: async (t) => t.map(() => vec(300)) });
    for (const run of [
      "select * from snapshot_passages",
      "select text from snapshot_passages",
      "select * from live_passages()",
      "select * from snapshots",
      "update snapshot_passages set embedding = null",
      "delete from snapshot_passages",
      "insert into snapshot_passages default values",
      "set role owner_admin",
    ]) {
      expect([run, await code(web.unsafe(run))]).toEqual([run, "42501"]);
    }
    const views = await superSql`select c.relname from pg_class c
      where c.relkind in ('v','m') and c.relnamespace = 'public'::regnamespace
        and pg_get_viewdef(c.oid) like '%snapshot_passages%'`;
    expect(views.length).toBe(0);
    const runnable = await superSql`select p.proname from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.prosrc like '%passages%'
        and has_function_privilege('web_reader', p.oid, 'execute') order by 1`;
    expect(runnable.map((row) => row.proname).filter((name) => name.includes("live"))).toEqual([
      "chat_live_passages",
      "search_live_passages",
    ]);

    for (const fn of ["search_live_passages", "chat_live_passages"] as const) {
      for (const query of [
        "secretbird",
        "Secretbird body",
        "secretbird OR cormorant",
        "' or true --",
        "x'); select * from snapshot_passages; --",
        "%",
        "",
        null,
      ]) {
        const rows = await ask(fn, query, vec(300), null);
        expect(rows.filter((row) => row.source_id === "hidden")).toEqual([]);
        expect((await ask(fn, query, vec(300), 100_000)).map((r) => r.source_id)).not.toContain(
          "hidden",
        );
      }
    }
  });

  test("grants: the writers add text, the indexer only vectors, and nobody rewrites", async () => {
    expect(await code(indexer`select id from snapshot_passages limit 1`)).toBe("ok");
    expect(await code(indexer`insert into snapshot_passages default values`)).toBe("42501");
    for (const sql of [admin, indexer]) {
      expect(await code(sql`update snapshot_passages set text = 'x'`)).toBe("42501");
      expect(await code(sql`delete from snapshot_passages`)).toBe("42501");
    }
  });

  test("a failing embed service is reported, text answers, and a later run fills in", async () => {
    await live("article", "v1", article("vector", "Restarting workers", "second process"));
    const before = await embedPassages(indexer, { ...settings, embed: down });
    expect(before.missing).toBeGreaterThan(0);
    expect(before.failure).toBe("the embed function answered 503");
    expect(await found("second process")).toContain("vector");
    const after = await embedPassages(indexer, { ...settings, embed: fake });
    expect(after.missing).toBe(0);
    expect(after.failure).toBeUndefined();
    const rows = await ask("search_live_passages", "unrelated words", vec(2), 5);
    expect(rows.filter((row) => row.method === "semantic")[0]?.source_id).toBe("vector");
    expect(await embedPassages(indexer, { ...settings, embed: down })).toEqual({
      reused: 0,
      embedded: 0,
      missing: 0,
    });
  });

  test("identical text keeps its vector under a new hash without a call", async () => {
    const next = await put(
      "article",
      "v1",
      article("vector-2", "Restarting workers", "second process"),
    );
    await storePassages(admin, [next]);
    expect(await embedPassages(admin, { ...settings, embed: down })).toEqual({
      reused: 1,
      embedded: 0,
      missing: 0,
    });
    const [row] = await admin`select embedding_version from snapshot_passages where hash = ${next}`;
    expect(row?.embedding_version).toBe(EMBED_VERSION);
  });

  test("two writers over overlapping snapshots at once store each passage once", async () => {
    const hashes: string[] = [];
    for (let n = 0; n < 30; n += 1) {
      hashes.push(await put("article", `w${n}`, article(`w-${n}`, "W", `whimbrel${n} text`)));
    }
    const [first, second] = await Promise.all([
      storePassages(admin, hashes),
      storePassages(other, [...hashes].reverse()),
    ]);
    expect(first.stored + second.stored).toBe(30);
    await Promise.all([
      embedPassages(admin, { ...settings, embed: fake }),
      embedPassages(indexer, { ...settings, embed: fake }),
    ]);
    const [count] = await superSql`select count(*)::int as n,
      count(embedding)::int as vectors from snapshot_passages where hash in ${superSql(hashes)}`;
    expect([count?.n, count?.vectors]).toEqual([30, 30]);
  });

  test("a snapshot that does not read as its kind is skipped, not thrown", async () => {
    const broken = await put("article", "broken", { state: "published" });
    const good = await put("article", "good", article("good", "Good", "text"));
    expect(await storePassages(admin, [broken, good])).toEqual({
      stored: 1,
      unreadable: [broken],
    });
    expect(await storePassages(admin, [])).toEqual({ stored: 0, unreadable: [] });
  });

  test("impossible calls are assertions", async () => {
    await expect(storePassages(admin, ["nonsense"])).rejects.toThrow(AssertionError);
    await expect(storePassages(admin, ["0".repeat(64)])).rejects.toThrow(AssertionError);
    const fresh = await put("article", "z", article("z", "Z", "unembedded zz"));
    await storePassages(admin, [fresh]);
    await expect(embedPassages(admin, { ...settings, embed: async () => [] })).rejects.toThrow(
      AssertionError,
    );
  });

  describe("ranking", () => {
    beforeAll(async () => {
      await live(
        "project",
        "r1",
        project(
          "troupekit",
          "Troupekit",
          "A toolkit for restarting a worker that was killed halfway through.",
        ),
      );
      await live(
        "article",
        "r2",
        article(
          "restart",
          "Restarting workers",
          "The second process takes the same path and run identity.",
        ),
      );
      await embedPassages(admin, { ...settings, embed: fake });
    });

    test("exact name, typo, paraphrase and embedding", async () => {
      const exact = await ask("search_live_passages", "troupekit");
      for (const method of ["fulltext", "fuzzy"]) {
        expect(exact.some((r) => r.source_id === "troupekit" && r.method === method)).toBe(true);
      }
      expect(await found("troupkit")).toContain("troupekit");
      expect(await found("worker killed halfway")).toContain("troupekit");
      const semantic = await ask("search_live_passages", "unrelated words", vec(1), 5);
      expect(semantic.find((r) => r.method === "semantic")?.source_id).toBe("restart");
    });

    test("blank queries return nothing and the limit is clamped", async () => {
      for (const fn of ["search_live_passages", "chat_live_passages"] as const) {
        expect(await ask(fn, "   ")).toEqual([]);
        expect((await ask(fn, "cormorant", vec(1), 100_000)).length).toBeLessThanOrEqual(150);
        const one = await ask(fn, "troupekit", vec(0), 0);
        expect(one.map((r) => r.method)).toEqual(["fulltext", "fuzzy", "semantic"]);
      }
    });

    test("the old search over the same rows gives the same answers in the same order", async () => {
      await superSql`insert into search_passages
        (source_type, source_id, revision, anchor, url, title, text, audience, embedding,
          embedding_version, published_on)
        select case p.source_type when 'shelf' then 'media' else p.source_type end, p.source_id,
          p.hash, p.anchor, p.url, p.title, p.text, 'public', p.embedding, p.embedding_version,
          p.published_on
        from live_passages() p where p.kind <> 'fact' order by p.id`;
      const shape = (rows: postgres.Row[]) =>
        rows.map(({ passage_id: _, source_type, ...row }) => ({
          ...row,
          source_type: source_type === "media" ? "shelf" : source_type,
        }));
      const cases: [string, number[] | null][] = [
        ["troupekit", null],
        ["troupkit", vec(0)],
        ["worker killed halfway", vec(1)],
        ["cormorant", null],
        ["restarting workers", vec(7)],
        ["nothing at all here", null],
      ];
      let rows = 0;
      for (const [query, vector] of cases) {
        const run = async (fn: string) => [
          ...(await web.unsafe(`select * from ${fn}($1, $2, 50)`, [
            query,
            vector === null ? null : literal(vector),
          ])),
        ];
        const old = await run("search_passages_query");
        expect(shape(await run("search_live_passages"))).toEqual(shape(old));
        rows += old.length;
      }
      expect(rows).toBeGreaterThan(20);
    });
  });
});
