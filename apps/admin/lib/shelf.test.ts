import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { type Connection, closeAll, connect, type Env } from "@myblog/db/client";
import { snapshotShelf } from "@myblog/ui/lib/shelf";
import { migrate, realRun } from "../../../scripts/db.ts";
import { listMedia, listPublicMedia, type MediaInput, parseMedia, saveMedia } from "./shelf.ts";

const GOOD: MediaInput = {
  id: "",
  kind: "book",
  title: "  Sample\n title ",
  creator: "Sample Author",
  url: "https://example.com/a",
  note: "A note",
  startedOn: "2026-01-02",
  finishedOn: "",
  position: "3",
  hidden: "on",
};

function reason(input: Partial<MediaInput>): string {
  const result = parseMedia({ ...GOOD, ...input });
  return result.ok ? "" : result.reason;
}

describe("parseMedia", () => {
  test("accepts a good form and flattens text", () => {
    const result = parseMedia(GOOD);
    expect(result.ok && result.value).toMatchObject({
      id: null,
      title: "Sample title",
      position: 3,
      hidden: true,
      finishedOn: null,
    });
  });

  test("a form without the Hidden box is public", () => {
    const result = parseMedia({ ...GOOD, hidden: null });
    expect(result.ok && result.value.hidden).toBe(false);
  });

  test("refuses a bad kind, title, position, link and dates", () => {
    expect(reason({ kind: "song" })).toContain("kind");
    expect(reason({ title: "  " })).toContain("title");
    for (const position of ["", "-1", "10000", "1.5", "x"]) {
      expect(reason({ position })).toContain("position");
    }
    for (const url of ["javascript:alert(1)", "http://example.com", "not a url", "https://a b"]) {
      expect(reason({ url })).toContain("https");
    }
    expect(reason({ startedOn: "2026-02-30" })).toContain("YYYY-MM-DD");
    expect(reason({ startedOn: "2026-05-01", finishedOn: "2026-04-01" })).toContain("precede");
    expect(reason({ id: "0" })).toContain("unknown");
  });

  test("a long title is cut to the database bound", () => {
    const result = parseMedia({ ...GOOD, title: "a".repeat(400) });
    expect(result.ok && result.value.title.length).toBe(300);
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
  const message = `shelf.test.ts database tests skipped: ${skipReason}`;
  if (required) throw new Error(message);
  console.warn(message);
}

const scratch = `sh_${randomBytes(6).toString("hex")}`;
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

describe.skipIf(skipReason !== "")("the media log against the real database", () => {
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
    await superSql`truncate media_entries, audit_events restart identity cascade`;
  });

  const publicTitles = async () =>
    (await web.sql`select title from public_media`).map((row) => row.title as string);

  test("a new entry starts hidden and appears on the public view once shown", async () => {
    expect(await saveMedia(admin, { ...GOOD, hidden: null })).toEqual({ ok: true });
    expect(await publicTitles()).toEqual([]);
    const [row] = await listMedia(admin);
    expect(row?.hidden).toBe(true);
    expect(await saveMedia(admin, { ...GOOD, id: String(row?.id), hidden: null })).toEqual({
      ok: true,
    });
    expect(await publicTitles()).toEqual(["Sample title"]);
    await saveMedia(admin, { ...GOOD, id: String(row?.id), hidden: "on" });
    expect(await publicTitles()).toEqual([]);
  });

  test("position orders the public view and the admin list", async () => {
    for (const [title, position] of [
      ["C", "30"],
      ["A", "10"],
      ["B", "20"],
    ] as const) {
      await saveMedia(admin, { ...GOOD, title, position, hidden: null });
    }
    for (const row of await listMedia(admin)) {
      await saveMedia(admin, {
        ...GOOD,
        id: String(row.id),
        title: row.title,
        position: String(row.position),
        hidden: null,
      });
    }
    expect(await publicTitles()).toEqual(["A", "B", "C"]);
    expect((await listMedia(admin)).map((row) => row.title)).toEqual(["A", "B", "C"]);
    const c = (await listMedia(admin)).find((row) => row.title === "C");
    await saveMedia(admin, { ...GOOD, id: String(c?.id), title: "C", position: "5", hidden: null });
    expect(await publicTitles()).toEqual(["C", "A", "B"]);
  });

  test("an unknown id is reported, a bad form writes nothing, each save is audited", async () => {
    expect(await saveMedia(admin, { ...GOOD, id: "999" })).toEqual({
      ok: false,
      reason: "unknown entry",
    });
    expect((await saveMedia(admin, { ...GOOD, url: "javascript:1" })).ok).toBe(false);
    expect(await listMedia(admin)).toEqual([]);
    await saveMedia(admin, GOOD);
    const audits = await superSql`select action from audit_events`;
    expect(audits.map((row) => row.action)).toEqual(["media.save"]);
  });

  test("an essay snapshot is a copy: editing the log later leaves it alone", async () => {
    await saveMedia(admin, { ...GOOD, title: "Before", hidden: null });
    const [row] = await listMedia(admin);
    await saveMedia(admin, { ...GOOD, id: String(row?.id), title: "Before", hidden: null });
    const snapshot = snapshotShelf(await listPublicMedia(admin));
    await saveMedia(admin, { ...GOOD, id: String(row?.id), title: "After", hidden: null });
    expect(snapshot).toEqual({ book: "Before" });
    await saveMedia(admin, { ...GOOD, title: "Hidden one", kind: "film" });
    expect(snapshotShelf(await listPublicMedia(admin))).toEqual({ book: "After" });
    expect(snapshotShelf(await listPublicMedia(admin))).toEqual({ book: "After" });
  });

  test("the web reader cannot write the log", async () => {
    await expect(
      web.sql`insert into media_entries (kind, title) values ('book', 'x')`,
    ).rejects.toThrow();
  });
});
