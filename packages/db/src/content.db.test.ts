import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { migrate, realRun } from "../../../scripts/db.ts";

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
  const message = `content.db.test.ts skipped: ${skipReason}. Start the stack and run bun run test:db.`;
  if (process.env.REQUIRE_DB === "1") throw new Error(message);
  console.warn(message);
}

const root = join(import.meta.dir, "../../..");
const migrationsDir = join(import.meta.dir, "../migrations");

const NEW_TABLES = [
  "articles",
  "article_sources",
  "article_notes",
  "article_updates",
  "article_revisions",
  "notes_unfinished",
  "profile",
  "resume_entries",
  "pages",
  "blobs",
  "media_assets",
  "media_variants",
];

function urlFor(database: string, role?: Role): string {
  const url = new URL(adminUrl);
  if (role !== undefined) {
    url.username = role;
    url.password = passwords[role];
  }
  url.pathname = `/${database}`;
  return url.toString();
}

function migrateDatabase(database: string, dir: string): string[] {
  return migrate(
    {
      run: realRun,
      env: {
        DATABASE_URL_LOCAL: urlFor(database),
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
    dir,
  );
}

const rawJsonb = { to: 3802, from: [3802], serialize: (v: string) => v, parse: JSON.parse };
const open = (url: string) =>
  postgres(url, { max: 1, onnotice: () => {}, types: { jsonb: rawJsonb } });
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const doc = (blocks: unknown[] = []) => JSON.stringify({ version: 1, blocks });
const READY = { state: "ready", published_on: "2026-01-01" };
const json = (value: unknown) => JSON.stringify(value);
const list = (items: (string | null)[]) =>
  `{${items.map((v) => (v === null ? "NULL" : `"${v.replace(/["\\]/g, "\\$&")}"`)).join(",")}}`;

const BAD_DOCS = [
  "[]",
  '"text"',
  "{}",
  json({ blocks: [] }),
  json({ version: 2, blocks: [] }),
  json({ version: "1", blocks: [] }),
  json({ version: 1 }),
  json({ version: 1, blocks: {} }),
  doc(["x".repeat(2_097_152)]),
];

let maintenance: postgres.Sql;
let superSql: postgres.Sql;
let admin: postgres.Sql;
let web: postgres.Sql;
let indexer: postgres.Sql;
const databases: string[] = [];

async function createDatabase(prefix: string): Promise<string> {
  const name = `${prefix}_${randomBytes(6).toString("hex")}`;
  await maintenance.unsafe(`create database ${name}`);
  databases.push(name);
  return name;
}

async function failsWith(code: string, run: () => PromiseLike<unknown>): Promise<void> {
  let thrown: unknown;
  try {
    await run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown, "statement should have failed").toBeDefined();
  expect((thrown as { code?: string }).code).toBe(code);
}

type Row = Record<string, string | number | boolean | Buffer | null>;

let serial = 0;
const next = () => `n${++serial}`;

async function insert(table: string, row: Row): Promise<postgres.Row> {
  const [created] = await admin`insert into ${admin(table)} ${admin(row)} returning *`;
  return created as postgres.Row;
}

const article = (over: Row = {}) =>
  insert("articles", { slug: next(), title: "Title", summary: "Summary", body: doc(), ...over });

const source = (articleId: string, over: Row = {}) =>
  insert("article_sources", {
    article_id: articleId,
    key: next(),
    owner: "octo-cat",
    repo: "hello.world",
    commit: "a".repeat(40),
    path: "src/index.ts",
    label: "The loop",
    ...over,
  });

const note = (articleId: string, over: Row = {}) =>
  insert("article_notes", {
    article_id: articleId,
    key: next(),
    kind: "text",
    text: json([{ type: "text", text: "a note" }]),
    ...over,
  });

const update = (articleId: string, over: Row = {}) =>
  insert("article_updates", {
    article_id: articleId,
    key: next(),
    on_date: "2026-02-01",
    kind: "correction",
    previous: "before",
    current: "after",
    reason: "why",
    ...over,
  });

const unfinished = (over: Row = {}) =>
  insert("notes_unfinished", {
    slug: next(),
    title: "Title",
    question: "Why?",
    status: "exploring",
    last_touched: "2026-02-01",
    body: doc(),
    ...over,
  });

const resume = (over: Row = {}) =>
  insert("resume_entries", { kind: "role", title: "Engineer", ...over });

const page = (over: Row = {}) =>
  insert("pages", { slug: next(), title: "Privacy", body: doc(), ...over });

const blob = (bytes: Buffer, over: Row = {}) =>
  insert("blobs", { hash: sha256(bytes), mime: "image/png", bytes, ...over });

async function refuses(rows: Row[], build: (over: Row) => Promise<unknown>): Promise<void> {
  for (const over of rows) await failsWith("23514", () => build(over));
}

describe.skipIf(skipReason !== "")("content tables against the live database", () => {
  beforeAll(async () => {
    maintenance = open(adminUrl);
    const scratch = await createDatabase("content");
    migrateDatabase(scratch, migrationsDir);
    superSql = open(urlFor(scratch));
    admin = open(urlFor(scratch, "owner_admin"));
    web = open(urlFor(scratch, "web_reader"));
    indexer = open(urlFor(scratch, "indexer"));
  }, 120_000);

  afterAll(async () => {
    for (const sql of [admin, web, indexer, superSql]) await sql?.end({ timeout: 5 });
    for (const name of databases)
      await maintenance?.unsafe(`drop database if exists ${name} with (force)`);
    await maintenance?.end({ timeout: 5 });
  });

  describe("articles", () => {
    test("a new article is a draft at version 1", async () => {
      const row = await article();
      expect([row.state, row.version, row.noindex, row.published_on]).toEqual([
        "draft",
        1,
        false,
        null,
      ]);
      expect(row.id).toMatch(/^[0-9a-f-]{36}$/);
    });

    test("slug pattern, length, reserved words and uniqueness", async () => {
      await article({ slug: "a".repeat(80) });
      await refuses(
        ["Upper", "a--b", "-a", "a b", "", "a".repeat(81), "index", "feed", "page"].map((slug) => ({
          slug,
        })),
        article,
      );
      await article({ slug: "taken" });
      await failsWith("23505", () => article({ slug: "taken" }));
    });

    test("previous slugs are clean, distinct and at most fifty", async () => {
      await article({ previous_slugs: list(["old-one", "old-two", "b".repeat(80)]) });
      await article({ previous_slugs: list(Array.from({ length: 50 }, (_, i) => `many-${i}`)) });
      await refuses(
        [
          ["Bad"],
          [""],
          ["a,b"],
          ["a".repeat(81)],
          ["index"],
          [null],
          ["twice", "twice"],
          Array.from({ length: 51 }, (_, i) => `over-${i}`),
        ].map((items) => ({ previous_slugs: list(items) })),
        article,
      );
      await refuses([{ slug: "self", previous_slugs: list(["self"]) }], article);
    });

    test("no previous slug may equal any article's slug", async () => {
      const current = await article({ slug: "current-slug", previous_slugs: list(["gone-slug"]) });
      await failsWith("23514", () => article({ previous_slugs: list(["current-slug"]) }));
      await failsWith("23514", () => article({ slug: "gone-slug" }));
      const other = await article();
      await failsWith(
        "23514",
        () => admin`update articles set slug = 'gone-slug' where id = ${other.id}`,
      );
      await failsWith(
        "23514",
        () => admin`update articles set previous_slugs = '{current-slug}' where id = ${other.id}`,
      );
      await admin`update articles set slug = 'renamed', previous_slugs = '{current-slug,gone-slug}'
        where id = ${current.id}`;
    });

    test("title, summary and the optional texts keep the file rules", async () => {
      await article({
        title: "t".repeat(200),
        summary: "s".repeat(500),
        seo_title: "t".repeat(200),
        seo_description: "d".repeat(500),
        session_book: "b".repeat(200),
        session_film: "f".repeat(200),
        session_game: "g".repeat(200),
        session_note: "n".repeat(500),
      });
      await refuses(
        [
          { ...READY, title: "  " },
          { title: "t".repeat(201) },
          { ...READY, summary: "" },
          { summary: "s".repeat(501) },
          { seo_title: " " },
          { seo_title: "t".repeat(201) },
          { seo_description: "d".repeat(501) },
          { session_book: "b".repeat(201) },
          { session_film: "" },
          { session_game: "g".repeat(201) },
          { session_note: "n".repeat(501) },
        ],
        article,
      );
    });

    test("a draft may have no title or summary yet, but cannot become ready like that", async () => {
      const draft = await article({ title: "", summary: "" });
      await failsWith(
        "23514",
        () =>
          admin`update articles set state = 'ready', published_on = '2026-01-01' where id = ${draft.id}`,
      );
    });

    test("tags are at most twenty non-blank strings of forty characters", async () => {
      await article({ tags: list(["two words", "a,b", "t".repeat(40)]) });
      await article({ tags: list(Array.from({ length: 20 }, (_, i) => `t${i}`)) });
      await refuses(
        [
          [""],
          ["ok", "  "],
          ["t".repeat(41)],
          [null],
          Array.from({ length: 21 }, (_, i) => `t${i}`),
        ].map((items) => ({ tags: list(items) })),
        article,
      );
    });

    test("state and dates", async () => {
      await article({ state: "ready", published_on: "2026-01-02", updated_on: "2026-01-02" });
      await article({ state: "withdrawn", published_on: "2026-01-02" });
      await article({ state: "draft", updated_on: "2026-01-02" });
      await refuses(
        [
          { state: "published", published_on: "2026-01-02" },
          { state: "ready" },
          { state: "withdrawn" },
          { published_on: "2026-01-02", updated_on: "2026-01-01" },
          { published_on: "1899-12-31" },
          { updated_on: "3000-01-01" },
        ],
        article,
      );
    });

    test("the body is a version 1 document within the size bound", async () => {
      await article({ body: doc([{ id: "b1", type: "divider" }]) });
      await refuses(
        BAD_DOCS.map((body) => ({ body })),
        article,
      );
    });

    test("every update raises the version by one, whatever the client sends", async () => {
      const row = await article();
      await failsWith("23514", () => article({ version: 0 }));
      const [first] = await admin`update articles set title = 'Second' where id = ${row.id}
        returning version, updated_at > created_at as stamped`;
      expect([first?.version, first?.stamped]).toEqual([2, true]);
      const [second] = await admin`update articles set version = 99 where id = ${row.id}
        returning version`;
      expect(second?.version).toBe(3);
      const stale = await admin`update articles set title = 'Lost' where id = ${row.id}
        and version = 1 returning id`;
      expect(stale.length).toBe(0);
    });

    test("the social image must exist and is cleared when it goes", async () => {
      await failsWith("23503", () =>
        article({ social_asset_id: "00000000-0000-0000-0000-000000000000" }),
      );
      const asset = await insert("media_assets", { name: "social" });
      const row = await article({ social_asset_id: asset.id });
      await admin`delete from media_assets where id = ${asset.id}`;
      const [after] = await admin`select social_asset_id from articles where id = ${row.id}`;
      expect(after?.social_asset_id).toBeNull();
    });
  });

  describe("article sources", () => {
    test("the commit is forty lowercase hex characters", async () => {
      const { id } = await article();
      await source(id, { commit: "0123456789abcdef".repeat(3).slice(0, 40) });
      await refuses(
        ["a".repeat(39), "a".repeat(41), "A".repeat(40), "g".repeat(40)].map((commit) => ({
          commit,
        })),
        (over) => source(id, over),
      );
    });

    test("lines are both absent or 1 <= start <= end", async () => {
      const { id } = await article();
      await source(id, { line_start: null, line_end: null });
      await source(id, { line_start: 1, line_end: 1 });
      await source(id, { line_start: 3, line_end: 9 });
      await refuses(
        [
          { line_start: 1 },
          { line_end: 1 },
          { line_start: 0, line_end: 1 },
          { line_start: 5, line_end: 4 },
        ],
        (over) => source(id, over),
      );
    });

    test("owner, repository, path and label keep the pin rules", async () => {
      const { id } = await article();
      await source(id, { owner: "a".repeat(39), repo: "_.-x", path: "a/.github/b c.md" });
      await refuses(
        [
          { owner: "-a" },
          { owner: "a-" },
          { owner: "a--b" },
          { owner: "a".repeat(40) },
          { repo: "." },
          { repo: ".." },
          { repo: "x.git" },
          { repo: "a/b" },
          { path: "" },
          { path: "/a" },
          { path: "a/" },
          { path: "a//b" },
          { path: "a/./b" },
          { path: "../a" },
          { path: "a\\b" },
          { path: "a\nb" },
          { label: " " },
          { key: "" },
        ],
        (over) => source(id, over),
      );
    });

    test("a key is unique in its article and only one source is primary", async () => {
      const { id } = await article();
      const other = await article();
      await source(id, { key: "main", is_primary: true });
      await source(id, { is_primary: false });
      await source(other.id, { key: "main", is_primary: true });
      await failsWith("23505", () => source(id, { key: "main" }));
      await failsWith("23505", () => source(id, { is_primary: true }));
    });
  });

  describe("article notes, updates and revisions", () => {
    test("a source note names an existing source of the same article", async () => {
      const { id } = await article();
      const other = await article();
      await source(id, { key: "mine" });
      await source(other.id, { key: "theirs" });
      const sourced = { kind: "source", text: null };
      await note(id, { ...sourced, source_key: "mine" });
      await failsWith("23503", () => note(id, { ...sourced, source_key: "absent" }));
      await failsWith("23503", () => note(id, { ...sourced, source_key: "theirs" }));
      await failsWith("23514", () => note(id, sourced));
      await failsWith("23514", () => note(id, { source_key: "mine" }));
      await failsWith(
        "23503",
        () => admin`delete from article_sources where article_id = ${id} and key = 'mine'`,
      );
    });

    test("note kind, key, text and payload shapes", async () => {
      const { id } = await article();
      await note(id, { key: "one-two" });
      await note(id, { kind: "compare", text: null, payload: json({ title: "x" }) });
      await refuses(
        [
          { kind: "other" },
          { key: "Bad_Key" },
          { key: "k".repeat(101) },
          { text: null },
          { text: json({}) },
          { text: json(["x".repeat(100_000)]) },
          { payload: json([]) },
          { payload: json({ x: "x".repeat(100_000) }) },
        ],
        (over) => note(id, over),
      );
    });

    test("updates keep the correction rules", async () => {
      const { id } = await article();
      await update(id, {
        block_id: "b1",
        kind: "judgement",
        previous: "p".repeat(1000),
        links: json(Array.from({ length: 10 }, () => "/writing/x")),
      });
      await refuses(
        [
          { kind: "edit" },
          { key: "Bad Key" },
          { key: "k".repeat(81) },
          { block_id: "" },
          { previous: "" },
          { current: "c".repeat(1001) },
          { reason: " " },
          { links: json({}) },
          { links: json(Array.from({ length: 11 }, () => "/x")) },
          { on_date: "1899-01-01" },
        ],
        (over) => update(id, over),
      );
    });

    test("a revision snapshot is an object", async () => {
      const { id } = await article();
      const revision = (over: Row) =>
        insert("article_revisions", { article_id: id, snapshot: json({ title: "x" }), ...over });
      await revision({});
      await refuses([{ snapshot: json([]) }, { snapshot: '"x"' }], revision);
    });

    test("deleting an article removes its children and only its own", async () => {
      const gone = await article();
      const kept = await article();
      const [project] = await admin`insert into projects (slug) values ('cascade') returning id`;
      for (const row of [gone, kept]) {
        await source(row.id, { key: "s" });
        await note(row.id, { kind: "source", source_key: "s", text: null });
        await update(row.id);
        await insert("article_revisions", { article_id: row.id, snapshot: "{}" });
        await insert("project_articles", {
          project_id: project?.id,
          article_slug: row.slug,
          article_id: row.id,
        });
      }
      await admin`insert into project_articles (project_id, article_slug) values (${project?.id}, 'unlinked')`;
      await admin`delete from articles where id = ${gone.id}`;
      for (const table of [
        "article_sources",
        "article_notes",
        "article_updates",
        "article_revisions",
        "project_articles",
      ]) {
        const count = async (id: string) =>
          (await admin`select count(*)::int as n from ${admin(table)} where article_id = ${id}`)[0]
            ?.n;
        expect([table, await count(gone.id), await count(kept.id)]).toEqual([table, 0, 1]);
      }
      const rest = await admin`select article_slug from project_articles
        where project_id = ${project?.id} order by article_slug`;
      expect(rest.map((r) => r.article_slug)).toEqual([kept.slug, "unlinked"].sort());
    });

    test("an article is linked to a project once", async () => {
      const row = await article();
      const [project] = await admin`insert into projects (slug) values ('once') returning id`;
      const link = (slug: string) =>
        insert("project_articles", {
          project_id: project?.id,
          article_slug: slug,
          article_id: row.id,
        });
      await link("first");
      await failsWith("23505", () => link("second"));
      await failsWith("23503", () =>
        insert("project_articles", {
          project_id: project?.id,
          article_slug: "ghost",
          article_id: "00000000-0000-0000-0000-000000000000",
        }),
      );
    });
  });

  describe("unfinished, profile, résumé and pages", () => {
    test("an unfinished note keeps the file rules and starts unpublished", async () => {
      const row = await unfinished({
        status: "completed",
        question: "q".repeat(500),
        next_experiment: "n".repeat(500),
        project_slug: "a-project",
        evidence: json(["https://example.com"]),
      });
      expect(row.published).toBe(false);
      await unfinished({ title: "", question: "" });
      await refuses(
        [
          { slug: "Bad" },
          { slug: "s".repeat(81) },
          { published: true, title: "" },
          { title: "t".repeat(201) },
          { published: true, question: " " },
          { question: "q".repeat(501) },
          { status: "done" },
          { last_touched: "3000-01-01" },
          { next_experiment: "" },
          { project_slug: "Not A Slug" },
          { evidence: json({}) },
          { evidence: json(Array.from({ length: 11 }, () => "/x")) },
          ...BAD_DOCS.map((body) => ({ body })),
        ],
        unfinished,
      );
      await failsWith("23505", () => unfinished({ slug: row.slug }));
      await failsWith("23502", () => unfinished({ last_touched: null }));
    });

    test("there is at most one profile", async () => {
      const profile = (over: Row = {}) => insert("profile", { name: "Sample Person", ...over });
      await refuses(
        [
          { id: 2 },
          { name: " " },
          { name: "n".repeat(101) },
          { short_bio: "" },
          { short_bio: "s".repeat(301) },
          { long_bio: "l".repeat(4001) },
          { handles: json({}) },
          { handles: json(Array.from({ length: 11 }, () => ({}))) },
          ...BAD_DOCS.map((body) => ({ body })),
        ],
        profile,
      );
      await profile({
        short_bio: "s".repeat(300),
        long_bio: "l".repeat(4000),
        handles: json([{ label: "x", url: "https://example.com" }]),
      });
      await failsWith("23505", () => profile());
    });

    test("résumé entries keep the kind, text and date rules", async () => {
      await resume({ start_date: "2024", end_date: "present" });
      await resume({
        start_date: "2024-03",
        end_date: "2025-12-31",
        organization: "o".repeat(2000),
        description: "d".repeat(2000),
        evidence: json([{ label: "x", href: "/x" }]),
      });
      await refuses(
        [
          { kind: "hobby" },
          { title: "" },
          { title: "t".repeat(2001) },
          { organization: " " },
          { description: "d".repeat(2001) },
          { start_date: "present" },
          { start_date: "2024-13" },
          { end_date: "03-2024" },
          { end_date: "2024-01-32" },
          { evidence: json({}) },
        ],
        resume,
      );
    });

    test("a page has a slug, a title and a document", async () => {
      await page({ slug: "privacy" });
      await refuses(
        [
          { slug: "Privacy Page" },
          { title: "" },
          { title: "t".repeat(201) },
          ...BAD_DOCS.map((body) => ({ body })),
        ],
        page,
      );
      await failsWith("23505", () => page({ slug: "privacy" }));
    });
  });

  describe("blobs and media", () => {
    test("the hash is the sha256 of the bytes", async () => {
      await blob(Buffer.from("real"));
      await failsWith("23514", () =>
        blob(Buffer.from("one"), { hash: sha256(Buffer.from("two")) }),
      );
      await failsWith(
        "23514",
        () => admin`update blobs set bytes = ${Buffer.from("swapped")}
          where hash = ${sha256(Buffer.from("real"))}`,
      );
    });

    test("only images and PDF up to 10 MB", async () => {
      for (const [i, mime] of ["image/webp", "image/jpeg", "application/pdf"].entries())
        await blob(Buffer.from(`mime ${i}`), { mime });
      await blob(Buffer.alloc(10_485_760, 1));
      await failsWith("23514", () => blob(Buffer.alloc(10_485_761, 1)));
      await failsWith("23514", () => blob(Buffer.alloc(0)));
      await failsWith("23514", () => blob(Buffer.from("<svg/>"), { mime: "image/svg+xml" }));
      await failsWith("23514", () => blob(Buffer.from("<p>"), { mime: "text/html" }));
    });

    test("assets have variants that point at blobs", async () => {
      const bytes = Buffer.from("variant");
      const { hash } = await blob(bytes);
      const asset = await insert("media_assets", {
        name: "photo",
        alt: "a".repeat(500),
        caption: "c".repeat(500),
      });
      const variant = (over: Row) =>
        insert("media_variants", {
          asset_id: asset.id,
          width: 640,
          height: 480,
          blob_hash: hash,
          ...over,
        });
      await variant({});
      await failsWith("23505", () => variant({}));
      await failsWith("23503", () => variant({ width: 1, blob_hash: "0".repeat(64) }));
      await refuses([{ width: 0 }, { width: 10_001 }, { width: 2, height: 0 }], variant);
      await refuses(
        [{ name: " " }, { name: "n".repeat(201) }, { alt: "a".repeat(501) }, { caption: "" }],
        (over) => insert("media_assets", { name: "x", ...over }),
      );
      await failsWith("23503", () => admin`delete from blobs where hash = ${hash}`);
      await admin`delete from media_assets where id = ${asset.id}`;
      expect((await admin`delete from blobs where hash = ${hash} returning hash`).length).toBe(1);
    });
  });

  describe("access", () => {
    test("row level security is enabled and forced on every new table", async () => {
      const rows = await superSql`select relname from pg_class
        where relnamespace = 'public'::regnamespace and relname in ${superSql(NEW_TABLES)}
          and relrowsecurity and relforcerowsecurity`;
      expect(rows.map((r) => r.relname).sort()).toEqual([...NEW_TABLES].sort());
    });

    test("web_reader and indexer are refused on every new table", async () => {
      for (const sql of [web, indexer]) {
        for (const table of NEW_TABLES) {
          await failsWith("42501", () => sql.unsafe(`select * from public.${table}`));
          await failsWith("42501", () => sql.unsafe(`insert into public.${table} default values`));
          await failsWith("42501", () => sql.unsafe(`delete from public.${table}`));
          const [priv] = await superSql`select has_any_column_privilege(${
            sql === web ? "web_reader" : "indexer"
          }, ${`public.${table}`}, 'SELECT, INSERT, UPDATE') as any`;
          expect([table, priv?.any]).toEqual([table, false]);
        }
      }
    });
  });

  describe("existing project_articles rows", () => {
    test("survive the migration unchanged and unlinked", async () => {
      const before = mkdtempSync(join(tmpdir(), "migrations-"));
      const database = await createDatabase("content_upgrade");
      const sql = open(urlFor(database));
      try {
        for (const name of readdirSync(migrationsDir).filter((n) => n < "0009"))
          copyFileSync(join(migrationsDir, name), join(before, name));
        migrateDatabase(database, before);
        await sql`insert into projects (slug) values ('kept')`;
        await sql`insert into project_articles (project_id, article_slug, position)
          select id, v.slug, v.position from projects,
          (values ('first-essay', 2), (${"l".repeat(120)}, 7)) as v(slug, position)`;
        const read = () =>
          sql`select project_id, article_slug, position from project_articles order by position`;
        const rows = [...(await read())];
        expect(rows.length).toBe(2);
        expect(migrateDatabase(database, migrationsDir)).toContain("0009_content.sql");
        expect([...(await read())]).toEqual(rows);
        const linked = await sql`select from project_articles where article_id is not null`;
        expect(linked.length).toBe(0);
      } finally {
        await sql.end({ timeout: 5 });
        rmSync(before, { recursive: true, force: true });
      }
    }, 120_000);
  });
});
