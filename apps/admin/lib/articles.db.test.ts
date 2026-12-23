import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Notes } from "@myblog/blocks/from-markdown";
import type { Doc } from "@myblog/blocks/model";
import { parseDoc } from "@myblog/blocks/parse";
import { closeAll } from "@myblog/db/client";
import { diff } from "@myblog/site/diff";
import { DEFAULT_FEATURES } from "@myblog/site/features";
import { readLive } from "@myblog/site/live";
import { release } from "@myblog/site/release";
import { DEFAULT_SITE_DESIGN, DEFAULT_SITE_IDENTITY, SITE_KEYS } from "@myblog/site/settings";
import { readWorking } from "@myblog/site/working";
import * as fc from "fast-check";
import postgres from "postgres";
import { validDoc } from "../../../packages/blocks/src/doc.arbitrary.ts";
import { migrate, realRun } from "../../../scripts/db.ts";
import { action, type SaveOutcome, type Tx } from "./action.ts";
import {
  createArticle,
  ESSAY_LIMITS,
  type EssayFields,
  type EssayInput,
  listArticles,
  readArticle,
  removeArticle,
  saveArticle,
} from "./articles.ts";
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
  throw new Error(`articles.db.test.ts: ${skipReason}`);
}

const scratch = `articles_${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dir, "../../..");

function urlFor(user: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${scratch}`;
  return url.toString();
}

type Answer = {
  status: string;
  version?: string;
  value?: { id: string };
  problems?: { path: string; reason: string }[];
};

type Essay = { fields: EssayFields; doc: Doc; notes: Notes };

function docOf(...blocks: unknown[]): Doc {
  const parsed = parseDoc({ version: 1, blocks });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.doc;
}

const words = (text: string) => [{ type: "text" as const, text }];
const para = (id: string, text: string, ...cites: string[]) => ({
  id,
  type: "paragraph",
  content: [...words(text), ...cites.map((noteId) => ({ type: "note", noteId }))],
});

function essay(over: Partial<EssayFields> = {}, doc = docOf(para("p", "Body.")), notes?: Notes) {
  const fields: EssayFields = {
    slug: "first-essay",
    title: "First essay",
    summary: "What it says.",
    tags: ["one", "two"],
    state: "ready",
    publishedOn: "2026-01-02",
    updatedOn: null,
    session: { book: null, film: null, game: null, note: null },
    share: { title: null, description: null, imageId: null, noindex: false },
    ...over,
  };
  return { fields, doc, notes: notes ?? new Map() } satisfies Essay;
}

describe.skipIf(skipReason !== "")("essays in the database", () => {
  let server: postgres.Sql;
  let superSql: postgres.Sql;
  let database: Database;

  async function post(
    save: (tx: Tx, data: unknown, version: string | null) => Promise<SaveOutcome<{ id: string }>>,
    value: unknown,
    version: string | null = null,
  ): Promise<Answer> {
    const route = action<unknown, { id: string }>(
      { ...ESSAY_LIMITS, parse: (data) => ({ ok: true, data }), save },
      { database, log: () => {} },
    );
    const response = await route(
      new Request("http://admin.localhost/writing/save", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ save: randomUUID(), version, value }),
      }),
    );
    return (await response.json()) as Answer;
  }

  type Sent = { id: string; fields: EssayFields; doc: Doc; notes: [string, unknown][] };

  const save = (id: string, version: string | null, { fields, doc, notes }: Essay) =>
    post(
      (tx, data, seen) => {
        const sent = data as Sent;
        return saveArticle(tx, { ...sent, notes: new Map(sent.notes) as Notes }, seen);
      },
      { id, fields, doc, notes: [...notes] },
      version,
    );
  const remove = (id: string, version: string | null) =>
    post((tx, _, seen) => removeArticle(tx, id, seen), null, version);
  const create = () => post((tx) => createArticle(tx), null);

  const read = async (id: string) => {
    const found = await readArticle(id, database);
    if (!found) throw new Error("the essay is gone");
    return found;
  };

  async function made(input = essay()): Promise<{ id: string; version: string }> {
    const created = await create();
    const id = created.value?.id as string;
    const saved = await save(id, created.version as string, input);
    expect(saved.problems).toBeUndefined();
    return { id, version: saved.version as string };
  }

  async function again(id: string, input: Essay): Promise<Answer> {
    const answer = await save(id, (await read(id)).version, input);
    expect(answer.problems).toBeUndefined();
    return answer;
  }

  async function dump() {
    const tables = [
      "articles",
      "article_notes",
      "article_sources",
      "article_updates",
      "project_articles",
      "audit_events",
    ];
    const rows = await Promise.all(
      tables.map(
        (table) => superSql`select to_jsonb(t)::text as row from ${superSql(table)} t order by 1`,
      ),
    );
    return rows.map((found) => found.map(({ row }) => row));
  }

  async function publish(): Promise<void> {
    await database(async (c) => {
      const { snapshots, problems } = await readWorking(c);
      expect(problems).toEqual([]);
      const changes = diff(snapshots, await readLive(c));
      expect((await release(c, changes, null)).ok).toBe(true);
    });
  }

  const listed = async (id: string) =>
    (await listArticles(database)).find((item) => item.id === id);

  const previousOf = async (id: string): Promise<string[]> =>
    (await superSql`select previous_slugs from articles where id = ${id}`)[0]?.previous_slugs;

  beforeAll(async () => {
    server = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await server.unsafe(`create database ${scratch}`);
    const base = new URL(adminUrl);
    const superUrl = urlFor(decodeURIComponent(base.username), decodeURIComponent(base.password));
    const env = {
      DATABASE_URL_LOCAL: superUrl,
      WEB_READER_PASSWORD: passwords.web_reader,
      INDEXER_PASSWORD: passwords.indexer,
      OWNER_ADMIN_PASSWORD: passwords.owner_admin,
    };
    migrate(
      { run: realRun, env, dotenv: () => ({}), now: () => new Date(), root, log: () => {} },
      "local",
      "packages/db/migrations",
    );
    superSql = postgres(superUrl, { max: 2, onnotice: () => {} });
    database = createDatabase(() => urlFor("owner_admin", passwords.owner_admin));
  }, 120_000);

  beforeEach(async () => {
    await superSql`truncate releases, release_items, live_items restart identity cascade`;
    await superSql`delete from articles`;
    await superSql`delete from projects`;
    await superSql`delete from audit_events`;
    await superSql`delete from settings`;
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
  });

  afterAll(async () => {
    await closeAll();
    await superSql?.end();
    await server?.unsafe(`drop database if exists ${scratch} with (force)`);
    await server?.end({ timeout: 1 });
  });

  test("a new essay is an empty draft at a free address, also the second time", async () => {
    const first = await create();
    const second = await create();
    expect([first.status, second.status]).toEqual(["saved", "saved"]);
    const one = await read(first.value?.id as string);
    const two = await read(second.value?.id as string);
    expect([one.fields.slug, two.fields.slug]).toEqual(["untitled", "untitled-2"]);
    expect(one.fields).toMatchObject({ state: "draft", title: "", publishedOn: null, tags: [] });
    expect(one.doc).toEqual({ version: 1, blocks: [] });
    expect(one.liveSlug).toBeNull();
    expect((await listed(one.id))?.state).toBe("hidden");
  });

  test("a new essay does not take an address another essay used before", async () => {
    await superSql`insert into articles (slug, previous_slugs, body)
      values ('other', '{untitled}', '{"version": 1, "blocks": []}')`;
    const made = await create();
    expect((await read(made.value?.id as string)).fields.slug).toBe("untitled-2");
  });

  test("what is saved is what is read back", async () => {
    const [asset] = await superSql`insert into media_assets (name) values ('A picture')
      returning id::text as id`;
    const input = essay(
      {
        updatedOn: "2026-02-03",
        session: { book: "A book", film: "A film", game: "A game", note: "Two\nlines" },
        share: { title: "Share", description: "Words", imageId: asset?.id, noindex: true },
      },
      docOf(para("p", "Cited.", "one")),
      new Map([["one", words("The note.")]]),
    );
    const { id, version } = await made(input);
    const found = await read(id);
    expect(found.fields).toEqual(input.fields);
    expect(found.doc).toEqual(input.doc);
    expect(found.notes).toEqual(input.notes);
    expect(found.version).toBe(version);
    expect(await listArticles(database)).toEqual([
      {
        id,
        version,
        title: "First essay",
        slug: "first-essay",
        publishedOn: "2026-01-02",
        tags: ["one", "two"],
        status: "ready",
        state: "new",
      },
    ]);
  });

  test("an essay that is not there is not found", async () => {
    expect(await readArticle(randomUUID(), database)).toBeNull();
    expect(await readArticle("1; drop table articles", database)).toBeNull();
    expect((await save(randomUUID(), "1", essay())).status).toBe("not_found");
    expect((await save("nonsense", "1", essay())).status).toBe("not_found");
  });

  test("a save from a second tab is a conflict and changes nothing", async () => {
    const { id, version } = await made();
    const first = await save(id, version, essay({ title: "From tab one" }));
    const before = await dump();
    const second = await save(id, version, essay({ title: "From tab two", slug: "tab-two" }));
    expect(second).toEqual({ status: "conflict", version: first.version });
    expect(await dump()).toEqual(before);
    expect((await save(id, null, essay())).status).toBe("invalid");
    expect((await save(id, "0 or 1=1", essay())).status).toBe("invalid");
    expect(await dump()).toEqual(before);
  });

  test("of two saves at the same moment one wins and the other is a conflict", async () => {
    const { id, version } = await made();
    const answers = await Promise.all(
      ["Left", "Right"].map((title) => save(id, version, essay({ title }))),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual(["conflict", "saved"]);
  });

  test("an address of an essay that was never live changes freely", async () => {
    const { id } = await made(essay({ slug: "draft-one", state: "draft" }));
    await again(id, essay({ slug: "draft-two", state: "draft" }));
    await again(id, essay({ slug: "draft-three" }));
    expect(await previousOf(id)).toEqual([]);
    expect((await read(id)).liveSlug).toBeNull();
  });

  test("a live address is kept once, and going back to it takes it out", async () => {
    const { id } = await made(essay({ slug: "a" }));
    await publish();
    await again(id, essay({ slug: "b" }));
    await again(id, essay({ slug: "c" }));
    expect(await previousOf(id)).toEqual(["a"]);
    expect((await read(id)).liveSlug).toBe("a");
    await again(id, essay({ slug: "a" }));
    expect(await previousOf(id)).toEqual([]);

    await again(id, essay({ slug: "b" }));
    await publish();
    await again(id, essay({ slug: "a" }));
    expect(await previousOf(id)).toEqual(["b"]);
    await again(id, essay({ slug: "b" }));
    expect(await previousOf(id)).toEqual(["a"]);
    expect((await read(id)).liveSlug).toBe("b");
  });

  test("an address stays reserved after the essay left the live site", async () => {
    const { id } = await made(essay({ slug: "a" }));
    await publish();
    await again(id, essay({ slug: "a", state: "draft" }));
    expect((await listed(id))?.state).toBe("leaving");
    await publish();
    expect((await read(id)).liveSlug).toBe("a");
    await again(id, essay({ slug: "b", state: "draft" }));
    expect(await previousOf(id)).toEqual(["a"]);
  });

  test("a taken address is refused with the essay's name and changes nothing", async () => {
    const holder = await made(essay({ slug: "old-home", title: "The holder" }));
    await publish();
    await again(holder.id, essay({ slug: "new-home", title: "The holder" }));
    const { id, version } = await made(essay({ slug: "mine" }));
    const before = await dump();
    for (const slug of ["new-home", "old-home"]) {
      const answer = await save(id, version, essay({ slug }));
      expect(answer.status).toBe("invalid");
      expect(answer.problems?.map(({ path }) => path)).toEqual(["slug"]);
      expect(answer.problems?.[0]?.reason).toContain('"The holder"');
    }
    expect(await dump()).toEqual(before);
  });

  test("two essays cannot take one address at the same moment", async () => {
    const one = await made(essay({ slug: "one" }));
    const two = await made(essay({ slug: "two" }));
    const answers = await Promise.all(
      [one, two].map(({ id, version }) => save(id, version, essay({ slug: "wanted" }))),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual(["invalid", "saved"]);
  });

  test("a new address keeps the essay on its projects", async () => {
    await superSql`insert into projects (slug, hidden) values ('tool', false), ('site', false)`;
    const { id } = await made(essay({ slug: "a" }));
    await superSql`insert into project_articles (project_id, article_slug, article_id)
      select id, 'a', case when slug = 'site' then ${id}::uuid end from projects`;
    const projects = async () => {
      const { snapshots } = await database((c) => readWorking(c));
      const found = snapshots.find((item) => item.kind === "article");
      return (found as unknown as { data: { projects: string[] } }).data.projects;
    };
    expect(await projects()).toEqual(["site", "tool"]);
    await again(id, essay({ slug: "b" }));
    expect(await projects()).toEqual(["site", "tool"]);
    const rows = await superSql`select article_slug from project_articles`;
    expect(rows.map((row) => row.article_slug)).toEqual(["b", "b"]);
  });

  test("notes are added, changed and removed with the text", async () => {
    const two = docOf(para("p", "Text.", "one", "two"));
    const notes = new Map([
      ["one", words("First.")],
      ["two", words("Second.")],
    ]);
    const { id } = await made(essay({}, two, notes));
    expect((await read(id)).notes).toEqual(notes);
    const changed = new Map([["two", words("Rewritten.")]]);
    await again(id, essay({}, docOf(para("p", "Text.", "two")), changed));
    expect((await read(id)).notes).toEqual(changed);
    await again(id, essay({}, docOf(para("p", "Text.")), changed));
    expect((await superSql`select key from article_notes`).length).toBe(0);
  });

  test("a cited note without words is refused with its path", async () => {
    const { id, version } = await made(
      essay({}, docOf(para("p", "Text.", "one")), new Map([["one", words("First.")]])),
    );
    const before = await dump();
    const doc = docOf(para("p", "Text.", "one", "two"));
    for (const notes of [
      new Map([["one", words("First.")]]),
      new Map([
        ["one", words("First.")],
        ["two", []],
      ]),
      new Map(),
    ]) {
      const answer = await save(id, version, essay({}, doc, notes));
      expect(answer.status).toBe("invalid");
      expect(answer.problems?.map(({ path }) => path)).toContain("notes.two");
    }
    const odd = await save(
      id,
      version,
      essay({}, docOf(para("p", "Text.", "A_b")), new Map([["A_b", words("x")]])),
    );
    expect(odd.problems?.map(({ path }) => path)).toEqual(["notes.A_b"]);
    expect(await dump()).toEqual(before);
  });

  test("source and compare notes, sources and updates survive a save", async () => {
    const { id } = await made(essay());
    await superSql`insert into article_sources
      (article_id, key, owner, repo, commit, path, label, is_primary)
      values (${id}, 'code', 'someone', 'tool', ${"a".repeat(40)}, 'src/a.ts', 'The code', true)`;
    const payload = { title: "Two runs", explanation: "They differ.", outputs: [] };
    await superSql`insert into article_notes (article_id, key, kind, source_key, text, payload)
      values (${id}, 'src', 'source', 'code', null, '{"excerpt": "const a = 1;"}'),
        (${id}, 'cmp', 'compare', null, ${JSON.stringify(words("Old."))}::text::jsonb,
          ${JSON.stringify(payload)}::text::jsonb)`;
    await superSql`insert into article_updates
      (article_id, key, on_date, kind, previous, current, reason)
      values (${id}, 'fix', '2026-03-04', 'correction', 'was', 'is', 'why')`;
    const rows = async () => [
      await superSql`select * from article_sources`,
      await superSql`select * from article_updates`,
      await superSql`select key, kind, source_key, payload from article_notes order by key`,
    ];
    const before = await rows();
    const doc = docOf(para("p", "Text.", "src", "cmp"));
    await again(id, essay({ title: "Changed" }, doc));
    expect(await rows()).toEqual(before);
    expect((await read(id)).notes).toEqual(new Map([["cmp", words("Old.")]]));
    await again(id, essay({}, doc, new Map([["src", words("About it.")]])));
    expect(await rows()).toEqual(before);
    const found = await read(id);
    expect(found.notes.get("src")).toEqual(words("About it."));
    expect(found.notes.get("cmp")).toEqual(words("Old."));
    expect(found.richNotes.map(({ key, kind, sourceKey }) => [key, kind, sourceKey])).toEqual([
      ["cmp", "compare", null],
      ["src", "source", "code"],
    ]);
    expect(found.sources).toMatchObject([{ key: "code", primary: true, path: "src/a.ts" }]);
    expect((await remove(id, found.version)).status).toBe("saved");
    expect((await superSql`select key from article_notes`).length).toBe(0);
    expect((await superSql`select key from article_sources`).length).toBe(0);
  });

  test("every refused field is named and nothing changes", async () => {
    const { id, version } = await made(essay({ state: "draft" }));
    const before = await dump();
    const long = "x".repeat(501);
    const cases: [Partial<EssayFields>, string][] = [
      [{ title: long }, "title"],
      [{ title: "two\nlines" }, "title"],
      [{ summary: long }, "summary"],
      [{ tags: Array(21).fill("t") }, "tags"],
      [{ tags: ["x".repeat(41)] }, "tags[0]"],
      [{ tags: [" "] }, "tags[0]"],
      [{ publishedOn: "2026-02-30" }, "publishedOn"],
      [{ publishedOn: "1899-01-01" }, "publishedOn"],
      [{ updatedOn: "2025-01-01" }, "updatedOn"],
      [{ updatedOn: "soon" }, "updatedOn"],
      [{ slug: "index" }, "slug"],
      [{ slug: "Not A Slug" }, "slug"],
      [{ slug: "" }, "slug"],
      [{ state: "withdrawn" as "draft" }, "state"],
      [{ state: "ready", title: "" }, "title"],
      [{ state: "ready", summary: "" }, "summary"],
      [{ state: "ready", publishedOn: null }, "publishedOn"],
      [{ session: { book: long, film: null, game: null, note: null } }, "session.book"],
      [
        { share: { title: null, description: long, imageId: null, noindex: false } },
        "share.description",
      ],
      [
        { share: { title: null, description: null, imageId: "logo", noindex: false } },
        "share.imageId",
      ],
      [
        { share: { title: null, description: null, imageId: randomUUID(), noindex: false } },
        "share.imageId",
      ],
      [{ tags: "one" as unknown as string[] }, "tags"],
      [{ title: 7 as unknown as string }, "title"],
    ];
    for (const [over, path] of cases) {
      const answer = await save(id, version, essay({ state: "draft", ...over }));
      expect([answer.status, answer.problems?.map((problem) => problem.path)]).toEqual([
        "invalid",
        [path],
      ]);
      expect(answer.problems?.[0]?.reason).toMatch(/^[A-Z].*\.$/);
    }
    expect(await dump()).toEqual(before);
  });

  test("a picture that is not in the library is refused in the text", async () => {
    const { id, version } = await made(essay({ state: "draft" }));
    const before = await dump();
    for (const assetId of [randomUUID(), "not-a-picture"]) {
      const image = { id: "i", type: "image", assetId, alt: "A picture", size: "text" };
      const quoted = { id: "q", type: "quote", children: [image] };
      const answer = await save(id, version, essay({ state: "draft" }, docOf(quoted)));
      expect(answer.problems).toEqual([
        {
          path: "body",
          reason: "A picture in the text is not in your library. Remove it or add it again.",
        },
      ]);
    }
    expect(await dump()).toEqual(before);
  });

  test("an essay taken off the site stays so, and no other can become so", async () => {
    const { id } = await made();
    await superSql`update articles set state = 'withdrawn' where id = ${id}`;
    await again(id, essay({ state: "withdrawn" as "draft", title: "Gone, retitled" }));
    expect((await read(id)).fields.state).toBe("withdrawn");
  });

  test("too many notes, or input of the wrong shape, is one named problem", async () => {
    const { id, version } = await made();
    const before = await dump();
    const many = Array.from({ length: 51 }, (_, n) => `n${n}`);
    const cited = await save(id, version, essay({}, docOf(para("p", "x", ...many))));
    expect(cited.problems?.map(({ path }) => path)).toEqual(["notes"]);
    const good = essay();
    const shapes: [unknown, unknown, string][] = [
      [null, new Map(), "fields"],
      ["essay", new Map(), "fields"],
      [good.fields, {}, "notes"],
    ];
    for (const [fields, notes, path] of shapes) {
      const answer = await post(
        (tx, _, seen) => saveArticle(tx, { id, doc: good.doc, fields, notes } as EssayInput, seen),
        null,
        version,
      );
      expect([answer.status, answer.problems?.map((problem) => problem.path)]).toEqual([
        "invalid",
        [path],
      ]);
    }
    expect(await dump()).toEqual(before);
  });

  test("the largest request the parser accepts is refused with a path", async () => {
    const { id, version } = await made();
    const before = await dump();
    const long = (prefix: string, n: number) => `${prefix}${n}`.padEnd(100, "x");
    const key = long("n", 0);
    const images = Array.from({ length: 4_999 }, (_, n) => ({
      id: long("i", n),
      type: "image",
      assetId: long("a", n),
      alt: "",
      size: "text",
    }));
    const content = Array(200_000 - 10).fill({ type: "note", noteId: key });
    const doc = docOf({ id: "p", type: "paragraph", content }, ...images);
    const started = performance.now();
    const answer = await save(id, version, essay({}, doc, new Map([[key, words("x")]])));
    console.log(`worst case refused in ${Math.round(performance.now() - started)} ms`);
    expect([answer.status, answer.problems?.map(({ path }) => path)]).toEqual([
      "invalid",
      ["body"],
    ]);
    expect(await dump()).toEqual(before);
  }, 60_000);

  test("a text too large to store is refused with a path", async () => {
    const { id, version } = await made();
    const before = await dump();
    const content = Array.from({ length: 40_000 }, () => ({
      type: "text",
      text: "x",
      marks: ["bold", "italic"],
    }));
    const body = docOf({ id: "p", type: "paragraph", content });
    const whole = await save(id, version, essay({}, body));
    expect(whole.problems?.map(({ path }) => path)).toEqual(["body"]);
    const huge = new Map([["one", words("é".repeat(60_000))]]);
    const note = await save(id, version, essay({}, docOf(para("p", "x", "one")), huge));
    expect(note.problems?.map(({ path }) => path)).toEqual(["notes.one"]);
    expect(await dump()).toEqual(before);
  });

  test("a removed essay stays on the live site until the next release", async () => {
    const { id } = await made();
    await publish();
    const current = (await read(id)).version;
    expect(await remove(id, "1")).toEqual({ status: "conflict", version: current });
    expect((await remove(id, current)).status).toBe("saved");
    expect(await readArticle(id, database)).toBeNull();
    expect((await remove(id, current)).status).toBe("saved");
    const live = () => superSql`select item_id from public_items where kind = 'article'`;
    expect((await live()).length).toBe(1);
    await publish();
    expect((await live()).length).toBe(0);
  });

  test("an essay is new, then live, then edited, then live", async () => {
    const { id } = await made();
    expect((await listed(id))?.state).toBe("new");
    await publish();
    expect((await listed(id))?.state).toBe("live");
    await again(id, essay({ title: "Retitled" }));
    expect((await listed(id))?.state).toBe("edited");
    const live = await superSql`select data ->> 'title' as title from public_items
      where kind = 'article'`;
    expect(live.map((row) => row.title)).toEqual(["First essay"]);
    await publish();
    expect((await listed(id))?.state).toBe("live");
  });

  test("an essay the site cannot read says why", async () => {
    const { id } = await made();
    await superSql`insert into article_notes (article_id, key, kind, text)
      values (${id}, 'stray', 'text', ${JSON.stringify(words("x"))}::text::jsonb)`;
    const found = await listed(id);
    expect(found?.state).toBe("unreadable");
    expect(found?.reason).toBe("The note stray is never cited in the body.");
  });

  test("any valid document with notes is saved and read back equal", async () => {
    const { id } = await made(essay({ state: "draft" }));
    const [asset] = await superSql`insert into media_assets (name) values ('In every draft')
      returning id::text as id`;
    await fc.assert(
      fc.asyncProperty(validDoc, async (raw) => {
        const cited = new Map<string, string>();
        const relabel = (value: unknown): void => {
          if (typeof value !== "object" || value === null) return;
          const node = value as Record<string, unknown>;
          if (node.type === "image") node.assetId = asset?.id;
          if (node.type === "note") {
            const old = node.noteId as string;
            node.noteId = cited.get(old) ?? `note-${cited.size % 50}`;
            cited.set(old, node.noteId as string);
          }
          for (const child of Object.values(node)) relabel(child);
        };
        const copy = structuredClone(raw);
        relabel(copy);
        const doc = docOf(...copy.blocks);
        const notes = new Map([...cited.values()].map((key) => [key, words(`About ${key}.`)]));
        await again(id, essay({ state: "draft" }, doc, notes));
        const found = await read(id);
        expect(found.doc).toEqual(doc);
        expect(found.notes).toEqual(notes);
      }),
      { numRuns: 40 },
    );
  }, 60_000);
});
