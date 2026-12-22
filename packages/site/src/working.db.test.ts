import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { closeAll, connect } from "@myblog/db/client";
import postgres from "postgres";
import { migrate, realRun } from "../../../scripts/db.ts";
import { diff } from "./diff";
import { DEFAULT_FEATURES } from "./features";
import { ITEM_KINDS, type ItemKind, type Snapshot } from "./kinds";
import {
  DEFAULT_SITE_DESIGN,
  DEFAULT_SITE_IDENTITY,
  parseSiteDesign,
  parseSiteFeatures,
  parseSiteIdentity,
} from "./settings";
import { validateRelease } from "./validate";
import { readWorking, type Working } from "./working";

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
if (skipReason !== "") {
  const message = `working.db.test.ts skipped: ${skipReason}. Start the stack and run bun run test:db.`;
  if (process.env.REQUIRE_DB === "1") throw new Error(message);
  console.warn(message);
}

const database = `working_${randomBytes(6).toString("hex")}`;

function urlFor(role?: "owner_admin"): string {
  const url = new URL(adminUrl);
  if (role !== undefined) {
    url.username = role;
    url.password = passwords[role];
  }
  url.pathname = `/${database}`;
  return url.toString();
}

const rawJsonb = { to: 3802, from: [3802], serialize: (v: string) => v, parse: JSON.parse };
const open = (url: string) =>
  postgres(url, { max: 1, onnotice: () => {}, types: { jsonb: rawJsonb } });

let maintenance: postgres.Sql;
let superSql: postgres.Sql;
let admin: postgres.Sql;

type Row = Record<string, string | number | boolean | Buffer | null>;

async function insert(table: string, row: Row): Promise<postgres.Row> {
  const [created] = await admin`insert into ${admin(table)} ${admin(row)} returning *`;
  return created as postgres.Row;
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const json = (value: unknown) => JSON.stringify(value);
const words = (items: string[]) => `{${items.join(",")}}`;
const text = (value: string) => ({ type: "text", text: value });
const para = (id: string, ...content: unknown[]) => ({ id, type: "paragraph", content });
const image = (id: string, assetId: string) => ({
  id,
  type: "image",
  assetId,
  alt: "A chart",
  size: "text",
});
const doc = (...blocks: unknown[]) => json({ version: 1, blocks });
const says = (value: string) => doc(para("p1", text(value)));
const PAST = "2020-01-01T00:00:00Z";
const FUTURE = "2999-01-01T00:00:00Z";

const excluded: [rule: string, marker: string][] = [];
const hidden = (rule: string, marker: string): string => {
  excluded.push([rule, marker]);
  return marker;
};

async function asset(name: string, alt: string): Promise<{ id: string; hash: string }> {
  const bytes = randomBytes(32);
  const hash = sha256(bytes);
  await insert("blobs", { hash, mime: "image/png", bytes });
  const created = await insert("media_assets", { name, alt });
  const id = String(created.id);
  await insert("media_variants", { asset_id: id, width: 640, height: 480, blob_hash: hash });
  return { id, hash };
}

async function repository(name: string, visibility: string, over: Row = {}): Promise<number> {
  const created = await insert("repositories", {
    github_id: Math.floor(Math.random() * 1e9),
    owner: "octo",
    name,
    full_name: `octo/${name}`,
    html_url: `https://github.com/octo/${name}`,
    observed_visibility: visibility,
    ...over,
  });
  return Number(created.id);
}

async function project(slug: string, over: Row = {}): Promise<string> {
  const created = await insert("projects", { slug, hidden: false, ...over });
  return String(created.id);
}

async function article(over: Row): Promise<string> {
  const created = await insert("articles", {
    title: "Title",
    summary: "Summary",
    state: "ready",
    published_on: "2026-01-02",
    body: says("Words"),
    ...over,
  });
  return String(created.id);
}

async function children(id: string, marker: string): Promise<void> {
  await insert("article_sources", {
    article_id: id,
    key: "main",
    owner: "octo",
    repo: `${marker}-repo`,
    commit: "a".repeat(40),
    path: `${marker}-path.ts`,
    label: `${marker}-source`,
  });
  await insert("article_notes", {
    article_id: id,
    key: "one",
    kind: "text",
    text: json([text(`${marker}-note`)]),
  });
  await insert("article_updates", {
    article_id: id,
    key: "fix",
    on_date: "2026-02-01",
    kind: "correction",
    previous: `${marker}-previous`,
    current: `${marker}-current`,
    reason: `${marker}-reason`,
  });
}

const fact = (label: string, over: Row = {}) =>
  insert("persona_facts", {
    label,
    body: `${label} body`,
    audience: "public",
    approved_at: PAST,
    ...over,
  });

const pdf = (name: string, over: Row = {}) => {
  const content = Buffer.from(`%PDF-1.7 ${name} ${randomBytes(8).toString("hex")}`);
  return insert("resume_pdfs", { filename: `${name}.pdf`, content, pages: 1, ...over }).then(() =>
    sha256(content),
  );
};

const ids = { article: "", withdrawn: "", cover: "", inline: "", shown: "", pdf: "" };

async function seed(): Promise<void> {
  const cover = await asset("zz-asset-name", "Public cover");
  const inline = await asset("inline", "Public inline image");
  const onPage = await asset("page", "Public page image");
  const unused = await asset("unused", "zz-unused-alt");
  const drafted = await asset("drafted", "zz-draft-alt");
  Object.assign(ids, { cover: cover.id, inline: inline.id, shown: onPage.id });
  hidden("media_assets.name is private", "zz-asset-name");
  hidden("an asset nothing uses", "zz-unused-alt");
  hidden("an asset nothing uses, its blob", unused.hash);
  hidden("an asset only a draft uses", "zz-draft-alt");
  hidden("an asset only a draft uses, its blob", drafted.hash);

  const shownRepo = await repository("public-repo", "public", {
    description: "Public repository summary",
    language: "TypeScript",
    topics: words(["public-topic"]),
  });
  const shown = await project("public-project", {
    repository_id: shownRepo,
    featured: true,
    demo_url: "https://demo.example.com",
    links: json([
      { label: "Public link", url: "https://example.com/more" },
      {
        label: "Old link",
        url: `http://${hidden("a project link that is not https", "zz-http")}.test`,
      },
    ]),
  });
  const hiddenProject = await project(hidden("a hidden project", "zz-hidden-project"), {
    hidden: true,
    title_override: "zz-hidden-project-title",
  });
  const withdrawnProject = await project(hidden("a withdrawn project", "zz-withdrawn-project"), {
    withdrawn_at: PAST,
  });
  const privateRepo = await repository("zz-private-repo", "private");
  const unknownRepo = await repository("zz-unknown-repo", "unknown");
  const privateProject = await project(hidden("a private repository", "zz-private-project"), {
    repository_id: privateRepo,
  });
  const unknownProject = await project(hidden("an unverified repository", "zz-unknown-project"), {
    repository_id: unknownRepo,
  });
  hidden("a private repository, its name", "zz-private-repo");

  await project("public-second", { position: 1, title_override: "Second public project" });
  await insert("project_articles", {
    project_id: (await admin`select id from projects where slug = 'public-second'`)[0]?.id,
    article_slug: "public-article",
  });

  ids.article = await article({
    slug: "public-article",
    previous_slugs: words(["public-old-slug"]),
    title: "Public article",
    social_asset_id: cover.id,
    session_book: "Public book",
    body: doc(
      para("p1", text("Public words"), { type: "note", noteId: "one" }),
      image("i1", inline.id),
    ),
  });
  await children(ids.article, "public");
  await insert("article_notes", {
    article_id: ids.article,
    key: "two",
    kind: "source",
    source_key: "main",
    payload: json({ excerpt: "Public excerpt" }),
  });
  await admin`update articles set body = ${doc(
    para(
      "p1",
      text("Public words"),
      { type: "note", noteId: "one" },
      { type: "note", noteId: "two" },
    ),
    image("i1", inline.id),
  )}::jsonb where id = ${ids.article}`;
  for (const [index, id] of [shown, hiddenProject, withdrawnProject].entries()) {
    await insert("project_articles", {
      project_id: id,
      article_slug: "public-article",
      article_id: ids.article,
      position: index,
    });
  }
  for (const id of [privateProject, unknownProject]) {
    await insert("project_articles", { project_id: id, article_slug: "public-article" });
  }

  const draft = await article({
    slug: hidden("a draft article", "zz-draft-slug"),
    state: "draft",
    title: "zz-draft-title",
    summary: "zz-draft-summary",
    social_asset_id: drafted.id,
    body: doc(para("p1", text("zz-draft-body")), image("i1", drafted.id)),
  });
  await children(draft, "zz-draft");
  for (const part of [
    "title",
    "summary",
    "body",
    "repo",
    "path",
    "source",
    "note",
    "previous",
    "current",
    "reason",
  ]) {
    hidden(`a draft article, its ${part}`, `zz-draft-${part}`);
  }

  await insert("article_revisions", {
    article_id: ids.article,
    snapshot: json({ title: hidden("a saved revision of an article", "zz-revision") }),
  });

  const retired = await asset("retired", "zz-gone-alt");
  hidden("an asset only a withdrawn article uses", "zz-gone-alt");
  hidden("an asset only a withdrawn article uses, its blob", retired.hash);
  ids.withdrawn = await article({
    social_asset_id: retired.id,
    slug: "public-gone",
    state: "withdrawn",
    title: "zz-gone-title",
    summary: "zz-gone-summary",
    tags: words(["zz-gone-tag"]),
    seo_title: "zz-gone-seo",
    session_note: "zz-gone-session",
    body: doc(para("p1", text("zz-gone-body")), image("i1", retired.id)),
  });
  await children(ids.withdrawn, "zz-gone");
  for (const part of [
    "title",
    "summary",
    "tag",
    "seo",
    "session",
    "body",
    "repo",
    "path",
    "source",
    "note",
    "previous",
    "current",
    "reason",
  ]) {
    hidden(`a withdrawn article, its ${part}`, `zz-gone-${part}`);
  }

  const unfinished = (slug: string, over: Row) =>
    insert("notes_unfinished", {
      slug,
      title: `${slug} title`,
      question: "Why?",
      status: "exploring",
      last_touched: "2026-02-01",
      body: says(`${slug} body`),
      ...over,
    });
  await unfinished("public-idea", { published: true, project_slug: "public-project" });
  await unfinished("public-orphan", { published: true, project_slug: "zz-hidden-project" });
  await unfinished(hidden("an unpublished unfinished note", "zz-unpublished"), {});

  await insert("media_entries", { kind: "book", title: "Public shelf book", private: false });
  await insert("media_entries", {
    kind: "film",
    title: hidden("a hidden shelf row", "zz-private-shelf"),
  });

  await insert("contact_links", {
    kind: "web",
    label: "Public contact",
    url: "https://example.com",
    public: true,
  });
  await insert("contact_links", {
    kind: "email",
    label: hidden("a contact link that is not public", "zz-private-contact"),
    url: "mailto:zz-private-contact@example.com",
  });

  await fact("Public fact", {
    effective_to: "2998-01-01T00:00:00Z",
    expires_at: "2997-01-01T00:00:00.500Z",
  });
  await fact(hidden("a private fact", "zz-fact-private"), { audience: "private" });
  await fact(hidden("an unapproved fact", "zz-fact-unapproved"), { approved_at: null });
  await fact(hidden("a fact approved in the future", "zz-fact-later"), { approved_at: FUTURE });
  await fact(hidden("a revoked fact", "zz-fact-revoked"), { revoked_at: PAST });
  await fact(hidden("an expired fact", "zz-fact-expired"), { expires_at: PAST });
  await fact(hidden("a fact not yet effective", "zz-fact-early"), { effective_from: FUTURE });
  await fact(hidden("a fact no longer effective", "zz-fact-ended"), { effective_to: PAST });

  await insert("persona_versions", { voice: "Public voice", published: true, published_at: PAST });
  await insert("persona_versions", {
    voice: hidden("an unpublished voice version", "zz-voice-draft"),
  });

  ids.pdf = await pdf("zz-pdf-filename", {
    sanitized: true,
    active: true,
    approved_at: PAST,
    activated_at: PAST,
  });
  const inactive = await pdf("zz-inactive", { sanitized: true, approved_at: PAST });
  const unapproved = await pdf("zz-unapproved", { sanitized: true });
  hidden("resume_pdfs.filename is private", "zz-pdf-filename");
  hidden("an inactive résumé PDF", inactive);
  hidden("an unapproved résumé PDF", unapproved);

  await insert("profile", { name: "Public person", body: says("Public about") });
  await insert("resume_entries", { kind: "role", title: "Public role" });
  await insert("pages", {
    slug: "privacy",
    title: "Public page",
    body: doc(image("i1", onPage.id)),
  });
  await insert("settings", {
    key: "site_identity",
    value: json({ name: "Public site" }),
    public: true,
  });
  await insert("settings", {
    key: "other_setting",
    value: json(hidden("a setting that is not a site row", "zz-other-setting")),
    public: true,
  });
}

const read = () =>
  readWorking(connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: urlFor("owner_admin") }));

function only<K extends ItemKind>(working: Working, kind: K) {
  return working.snapshots.filter((item) => item.kind === kind) as Extract<Snapshot, { kind: K }>[];
}

describe.skipIf(skipReason !== "")("readWorking", () => {
  let working: Working;
  let emitted = "";

  beforeAll(async () => {
    maintenance = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await maintenance.unsafe(`create database ${database}`);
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
        root: join(import.meta.dir, "../../.."),
        log: () => {},
      },
      "local",
      join(import.meta.dir, "../../db/migrations"),
    );
    superSql = open(urlFor());
    admin = open(urlFor("owner_admin"));
    await seed();
    working = await read();
    emitted = JSON.stringify(working);
  }, 120_000);

  afterAll(async () => {
    await closeAll();
    await admin?.end({ timeout: 5 });
    await superSql?.end({ timeout: 5 });
    await maintenance?.unsafe(`drop database if exists ${database} with (force)`);
    await maintenance?.end({ timeout: 5 });
  });

  test("reads every kind with no problem, and the result can be released", () => {
    expect(working.problems).toEqual([]);
    expect([...new Set(working.snapshots.map((item) => item.kind))]).toEqual(
      expect.arrayContaining([...ITEM_KINDS]),
    );
    const published = working.snapshots.map((item) => ({ ...item, hash: "0".repeat(64) }));
    expect(validateRelease(working.snapshots, published)).toEqual([]);
  });

  test("finds no change after its snapshots are stored as jsonb and read back", async () => {
    const [row] = await superSql`select ${json(working.snapshots)}::jsonb as stored`;
    const stored = ((row?.stored ?? []) as Snapshot[]).map((item) => ({
      ...item,
      hash: "0".repeat(64),
    }));
    expect(stored).toHaveLength(working.snapshots.length);
    expect(diff(working.snapshots, stored)).toEqual([]);
  });

  test("keeps everything private out of what it emits", () => {
    expect(excluded.filter(([, marker]) => emitted.includes(marker))).toEqual([]);
    expect(excluded.length).toBeGreaterThan(50);
  });

  test("publishes a ready article with everything that belongs to it", () => {
    const item = only(working, "article").find((entry) => entry.id === ids.article);
    expect(item?.data).toMatchObject({
      state: "published",
      slug: "public-article",
      previousSlugs: ["public-old-slug"],
      publishedOn: "2026-01-02",
      share: { imageId: ids.cover, noindex: false },
      session: { book: "Public book" },
      projects: ["public-project", "public-second"],
      sources: [{ key: "main", label: "public-source", primary: false }],
      notes: [
        { key: "one", kind: "text" },
        { key: "two", kind: "source", sourceKey: "main", excerpt: "Public excerpt" },
      ],
      updates: [{ key: "fix", date: "2026-02-01", current: "public-current" }],
    });
  });

  test("gives a withdrawn article as its addresses only", () => {
    const item = only(working, "article").find((entry) => entry.id === ids.withdrawn);
    expect(item?.data).toEqual({ state: "withdrawn", slug: "public-gone", previousSlugs: [] });
  });

  test("builds a project from its repository and keeps only https links", () => {
    expect(only(working, "project").map((item) => item.data)).toMatchObject([
      {
        slug: "public-project",
        title: "public-repo",
        summary: "Public repository summary",
        status: "active",
        order: 0,
        featured: true,
        demoUrl: "https://demo.example.com",
        repositoryUrl: "https://github.com/octo/public-repo",
        language: "TypeScript",
        topics: ["public-topic"],
        links: [{ label: "Public link", url: "https://example.com/more" }],
      },
      { slug: "public-second", title: "Second public project", links: [] },
    ]);
  });

  test("names a public project on an unfinished note and no other", () => {
    const projects = only(working, "unfinished").map((item) => [item.data.slug, item.data.project]);
    expect(projects).toEqual([
      ["public-idea", "public-project"],
      ["public-orphan", undefined],
    ]);
  });

  test("ends a fact at the earlier of its end and its expiry", () => {
    expect(only(working, "fact").map((item) => item.data.effectiveTo)).toEqual([
      "2997-01-01T00:00:00.500Z",
    ]);
  });

  test("emits the active résumé PDF, images in use and the stored site fields", () => {
    expect(only(working, "resume_pdf")).toEqual([
      { kind: "resume_pdf", id: "resume_pdf", data: { blob: ids.pdf } },
    ]);
    expect(
      only(working, "asset")
        .map((item) => item.id)
        .sort(),
    ).toEqual([ids.cover, ids.inline, ids.shown].sort());
    expect(only(working, "site")[0]?.data).toEqual({
      ...DEFAULT_SITE_IDENTITY,
      ...DEFAULT_SITE_DESIGN,
      name: "Public site",
      features: DEFAULT_FEATURES,
    });
  });

  test("leaves out an active PDF approved in the future", async () => {
    await admin`update resume_pdfs set approved_at = ${FUTURE} where active`;
    const result = await read();
    await admin`update resume_pdfs set approved_at = ${PAST} where active`;
    expect(only(result, "resume_pdf")).toEqual([]);
    expect(JSON.stringify(result)).not.toContain(ids.pdf);
  });

  test("reports an active PDF that never passed the upload check", async () => {
    await admin`update resume_pdfs set sanitized = false where active`;
    const result = await read();
    await admin`update resume_pdfs set sanitized = true where active`;
    expect(JSON.stringify(result)).not.toContain(ids.pdf);
    expect(result.problems.map((p) => [p.kind, p.title])).toEqual([["resume_pdf", "Résumé PDF"]]);
  });

  test("names a broken item and still reads the rest", async () => {
    const id = await project("broken-project", {
      title_override: "Broken project",
      links: json([{ label: "No address" }]),
    });
    await admin`update article_notes set payload = ${json({ excerpt: "x", secret: "zz-payload" })}::jsonb
      where article_id = ${ids.article} and key = 'two'`;
    const result = await read();
    await admin`delete from projects where slug = 'broken-project'`;
    await admin`update article_notes set payload = ${json({ excerpt: "Public excerpt" })}::jsonb
      where article_id = ${ids.article} and key = 'two'`;
    expect(result.problems).toContainEqual({
      kind: "project",
      id,
      title: "Broken project",
      path: "links[0].url",
      reason: "must be an http, https or mailto URL or a site path, without credentials",
    });
    expect(result.problems).toContainEqual(
      expect.objectContaining({ kind: "article", id: ids.article, path: "notes[1].secret" }),
    );
    expect(JSON.stringify(result.snapshots)).not.toContain("zz-payload");
    expect(only(result, "project")).toHaveLength(2);
    expect(only(result, "article")).toHaveLength(1);
  });

  test("gives the default site when nothing is stored, and refuses a private or bad row", async () => {
    await admin`delete from settings where key = 'site_identity'`;
    const bare = await read();
    await insert("settings", { key: "site_identity", value: json({ name: "zz-closed" }) });
    await insert("settings", { key: "site_design", value: json({ accent: "red" }), public: true });
    const refused = await read();
    await admin`delete from settings where key like 'site_%'`;
    await insert("settings", {
      key: "site_identity",
      value: json({ name: "Public site" }),
      public: true,
    });
    expect(only(bare, "site")[0]?.data.name).toBe(DEFAULT_SITE_IDENTITY.name);
    expect(only(refused, "site")).toEqual([]);
    expect(refused.problems.map((problem) => problem.path).sort()).toEqual([
      "site_design.accent",
      "site_identity",
    ]);
    expect(JSON.stringify(refused)).not.toContain("zz-closed");
  });

  test("runs the same statements for one item as for many, in one repeatable read", async () => {
    const statements: string[] = [];
    const counted = postgres(urlFor("owner_admin"), {
      max: 1,
      debug: (_connection, query) => statements.push(query),
    });
    await readWorking({ sql: counted });
    statements.length = 0;
    await readWorking({ sql: counted });
    const before = statements.length;
    for (const slug of ["extra-one", "extra-two", "extra-three"]) await article({ slug });
    statements.length = 0;
    const result = await readWorking({ sql: counted });
    await counted.end({ timeout: 5 });
    await admin`delete from articles where slug like 'extra-%'`;
    expect(only(result, "article")).toHaveLength(5);
    expect(statements.length).toBe(before);
    expect(statements[0]).toBe("begin isolation level repeatable read read only");
  });

  test("shows one moment even when a row is committed while it reads", async () => {
    let pending: Promise<Working> | undefined;
    await superSql.begin(async (tx) => {
      await tx`lock table resume_entries in access exclusive mode`;
      pending = read();
      for (let waiting = 0; waiting === 0; ) {
        await Bun.sleep(20);
        const [row] = await tx`select count(*)::int as n from pg_locks
          where not granted and relation = 'resume_entries'::regclass`;
        waiting = row?.n ?? 0;
      }
      await tx`insert into contact_links (kind, label, url, public)
        values ('web', 'Committed mid-read', 'https://example.com/late', true)`;
    });
    const result = await (pending as Promise<Working>);
    const after = await read();
    await admin`delete from contact_links where label = 'Committed mid-read'`;
    expect(only(result, "contact")).toHaveLength(1);
    expect(only(after, "contact")).toHaveLength(2);
  }, 30_000);
});

describe("stored site rows", () => {
  test("take defaults that pass the contract and hold no owner", () => {
    expect(parseSiteIdentity(undefined)).toEqual({ ok: true, data: DEFAULT_SITE_IDENTITY });
    expect(parseSiteDesign({})).toEqual({ ok: true, data: DEFAULT_SITE_DESIGN });
    expect(parseSiteFeatures(undefined)).toEqual({ ok: true, data: DEFAULT_FEATURES });
    expect(DEFAULT_SITE_IDENTITY.name).toBe("My site");
  });

  test("refuse a bad value, a field of another row and a shape that is not an object", () => {
    expect(parseSiteDesign({ colorMode: "sepia" }).ok).toBe(false);
    expect(parseSiteIdentity({ accent: "#000000" }).ok).toBe(false);
    expect(parseSiteIdentity(null).ok).toBe(false);
    expect(parseSiteFeatures([]).ok).toBe(false);
    expect(parseSiteFeatures({ chat: "yes" }).ok).toBe(false);
  });

  test("read a stored feature row with a missing feature as off", () => {
    const result = parseSiteFeatures({ writing: true, later: true });
    expect(result.ok && [result.data.writing, result.data.shelf]).toEqual([true, false]);
  });
});
