import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { toEditor } from "@myblog/blocks/editor";
import type { Doc } from "@myblog/blocks/model";
import { parseDoc } from "@myblog/blocks/parse";
import { closeAll } from "@myblog/db/client";
import { diff } from "@myblog/site/diff";
import { DEFAULT_FEATURES } from "@myblog/site/features";
import { readLive } from "@myblog/site/live";
import { release } from "@myblog/site/release";
import { DEFAULT_SITE_DESIGN, DEFAULT_SITE_IDENTITY, SITE_KEYS } from "@myblog/site/settings";
import { readWorking } from "@myblog/site/working";
import postgres from "postgres";
import { migrate, realRun } from "../../../scripts/db.ts";
import { action } from "./action.ts";
import { ESSAY_LIMITS, readArticle } from "./articles.ts";
import { createDatabase, type Database } from "./database.ts";
import {
  type EssayRequest,
  type EssayStored,
  parseEssayRequest,
  readEssayPage,
  saveEssayRequest,
} from "./essay-page.ts";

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
  throw new Error(`essay-page.db.test.ts: ${skipReason}`);
}

const scratch = `essay_page_${randomBytes(6).toString("hex")}`;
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
  value?: EssayStored;
  problems?: { path: string; reason: string }[];
};
type Draft = Extract<EssayRequest, { op: "save" }>;

function docOf(...blocks: unknown[]): Doc {
  const parsed = parseDoc({ version: 1, blocks });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.doc;
}

const para = (id: string, text: string) => ({
  id,
  type: "paragraph",
  content: [{ type: "text", text }],
});
const content = (text: string) => toEditor(docOf(para("b1", text)), new Map());

describe.skipIf(skipReason !== "")("the essay page in the database", () => {
  let server: postgres.Sql;
  let superSql: postgres.Sql;
  let database: Database;

  async function send(value: unknown, version: string | null = null): Promise<Answer> {
    const route = action<EssayRequest, EssayStored>(
      { ...ESSAY_LIMITS, parse: parseEssayRequest, save: saveEssayRequest },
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

  async function made() {
    const answer = await send({ op: "new" });
    return { id: answer.value?.id as string, version: answer.version as string };
  }

  const draft = (id: string, over: Partial<Draft> = {}): Draft => ({
    op: "save",
    id,
    title: "A first essay",
    content: content("Words."),
    date: "2026-01-02",
    tags: "one, two",
    summary: "What it says.",
    slug: "untitled",
    follows: true,
    state: "draft",
    ...over,
  });

  async function save(id: string, over: Partial<Draft> = {}): Promise<Answer> {
    const [row] = await superSql`select version::text as version from articles where id = ${id}`;
    return send(draft(id, over), row?.version as string);
  }

  const stored = async (id: string) => {
    const essay = await readArticle(id, database);
    if (!essay) throw new Error("the essay is gone");
    return essay;
  };

  async function publish(): Promise<void> {
    await database(async (c) => {
      const { snapshots, problems } = await readWorking(c);
      expect(problems).toEqual([]);
      expect((await release(c, diff(snapshots, await readLive(c)), null)).ok).toBe(true);
    });
  }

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
    await superSql?.end({ timeout: 1 });
    await server?.unsafe(`drop database if exists ${scratch} with (force)`);
    await server?.end({ timeout: 1 });
  });

  test("a new essay is an empty draft, and removing it takes it away", async () => {
    const { id, version } = await made();
    const page = (await readEssayPage(id, database))?.page;
    expect(page).toMatchObject({ title: "", slug: "untitled", follows: true, state: "draft" });
    expect(page?.content.type).toBe("doc");
    expect((await send({ op: "remove", id }, "99")).status).toBe("conflict");
    expect((await send({ op: "remove", id }, version)).status).toBe("saved");
    expect(await readEssayPage(id, database)).toBeNull();
    expect(await readEssayPage("nothing", database)).toBeNull();
  });

  test("the address follows the title until it is changed by hand", async () => {
    const { id } = await made();
    const first = await save(id);
    expect(first.value?.slug).toBe("a-first-essay");
    expect((await save(id, { title: "Ça va, l'été!", slug: "a-first-essay" })).value?.slug).toBe(
      "ca-va-lete",
    );
    expect((await readEssayPage(id, database))?.page.follows).toBe(true);
    await save(id, { slug: "mine", follows: false });
    expect((await readEssayPage(id, database))?.page.follows).toBe(false);
    expect((await save(id, { title: "Other", slug: "mine", follows: false })).value?.slug).toBe(
      "mine",
    );
  });

  test("a title another essay has gets the next free address", async () => {
    const one = await made();
    await save(one.id);
    const two = await made();
    const answer = await save(two.id, { slug: "untitled" });
    expect(answer.value).toMatchObject({ slug: "a-first-essay-2", held: [] });
    const three = await made();
    expect((await save(three.id, { title: "Index" })).value?.slug).toBe("index-essay");
  });

  test("a live essay keeps its address when the title changes", async () => {
    const { id } = await made();
    await save(id, { state: "ready" });
    await publish();
    const answer = await save(id, {
      title: "Renamed",
      slug: "a-first-essay",
      state: "ready",
    });
    expect(answer.value?.slug).toBe("a-first-essay");
    const page = (await readEssayPage(id, database))?.page;
    expect(page).toMatchObject({ follows: false, liveSlug: "a-first-essay" });
  });

  test("a taken address chosen by hand is said, and the words are saved", async () => {
    const one = await made();
    await save(one.id);
    const two = await made();
    const answer = await save(two.id, {
      title: "Second",
      slug: "a-first-essay",
      follows: false,
      content: content("Kept words."),
    });
    expect(answer.status).toBe("saved");
    expect(answer.value?.held.map(({ path }) => path)).toEqual(["slug"]);
    const after = await stored(two.id);
    expect(after.fields.slug).toBe("untitled");
    expect(after.fields.title).toBe("Second");
    expect(JSON.stringify(after.doc)).toContain("Kept words.");
  });

  test("ready with things missing saves the words as a draft and names each", async () => {
    const { id } = await made();
    const answer = await save(id, { state: "ready", summary: "  ", date: "" });
    expect(answer.status).toBe("saved");
    expect(answer.value?.state).toBe("draft");
    expect(answer.value?.held).toEqual([
      { path: "summary", reason: "Add a summary to make it ready.", unsaved: false },
      { path: "publishedOn", reason: "Add a date to make it ready.", unsaved: false },
    ]);
    expect((await stored(id)).fields).toMatchObject({ title: "A first essay", state: "draft" });
    expect((await save(id, { state: "ready" })).value).toMatchObject({ state: "ready", held: [] });
  });

  test("clearing what a live essay needs never takes it off the site", async () => {
    const { id } = await made();
    await save(id, { state: "ready" });
    await publish();
    const answer = await save(id, {
      state: "ready",
      summary: "",
      title: "",
      slug: "a-first-essay",
      content: content("New words."),
    });
    expect(answer.value?.state).toBe("ready");
    expect(answer.value?.held.map(({ path }) => path)).toEqual(["title", "summary"]);
    const after = await stored(id);
    expect(after.fields).toMatchObject({ title: "A first essay", summary: "What it says." });
    expect(JSON.stringify(after.doc)).toContain("New words.");
  });

  test("a value that is too long is left as it was, and the rest is saved", async () => {
    const { id } = await made();
    await save(id);
    const answer = await save(id, {
      summary: "x".repeat(501),
      tags: "y".repeat(41),
      content: content("Later words."),
      slug: "a-first-essay",
    });
    expect(answer.status).toBe("saved");
    expect(answer.value?.held.map(({ path }) => path).sort()).toEqual(["summary", "tags"]);
    const after = await stored(id);
    expect(after.fields).toMatchObject({ summary: "What it says.", tags: ["one", "two"] });
    expect(JSON.stringify(after.doc)).toContain("Later words.");
  });

  test("what the page does not show survives a save", async () => {
    const { id } = await made();
    const [asset] = await superSql`insert into media_assets (name) values ('Share')
      returning id::text as id`;
    await superSql`update articles set updated_on = '2026-02-03', session_book = 'A book',
      session_film = 'A film', session_game = 'A game', session_note = 'A note',
      seo_title = 'Share title', seo_description = 'Share words',
      social_asset_id = ${asset?.id}, noindex = true where id = ${id}`;
    const before = (await stored(id)).fields;
    expect((await save(id)).value?.held).toEqual([]);
    const after = (await stored(id)).fields;
    expect(after.updatedOn).toBe(before.updatedOn);
    expect(after.session).toEqual(before.session);
    expect(after.share).toEqual(before.share);
    const late = await save(id, { date: "2026-03-01" });
    expect(late.value?.held.map(({ path }) => path)).toEqual(["publishedOn"]);
    expect((await stored(id)).fields.publishedOn).toBe("2026-01-02");
  });

  test("text the essay cannot hold is refused at the text and nothing is written", async () => {
    const { id, version } = await made();
    const link = { type: "link", attrs: { href: "javascript:alert(1)" } };
    const bad = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "b1" },
          content: [{ type: "text", text: "x", marks: [link] }],
        },
      ],
    };
    const answer = await send(draft(id, { content: bad }), version);
    expect(answer.status).toBe("invalid");
    expect(answer.problems?.[0]?.path).toBe("body");
    expect(answer.problems?.[0]?.reason).toMatch(/^Not saved: a part of the text /);
    expect((await stored(id)).version).toBe(version);
  });

  test("a request of the wrong shape is refused", async () => {
    const { id, version } = await made();
    for (const value of [null, {}, { op: "save", id }, { ...draft(id), tags: 3 }]) {
      expect((await send(value, version)).status).toBe("invalid");
    }
    expect((await send(draft(id), "9999")).status).toBe("conflict");
  });
});
