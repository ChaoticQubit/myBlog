import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { closeAll, connect } from "@myblog/db/client";
import { diff } from "@myblog/site/diff";
import { readLive } from "@myblog/site/live";
import { release } from "@myblog/site/release";
import { readWorking } from "@myblog/site/working";
import type { ShelfData, ShelfItem } from "@myblog/ui/admin/ShelfScreen";
import postgres from "postgres";
import { migrate, realRun } from "../../../scripts/db.ts";
import { createDatabase, type Database } from "./database.ts";
import { readShelf, shelfRoute } from "./shelf.ts";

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
  throw new Error(`shelf.db.test.ts: ${skipReason}`);
}

const scratch = `shelf_${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dir, "../../..");

function urlFor(user: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${scratch}`;
  return url.toString();
}

const ENTRY = {
  op: "save",
  id: null,
  kind: "book",
  title: "Sample book",
  creator: "Sample Author",
  url: "",
  note: "",
  startedOn: "",
  finishedOn: "",
  position: "0",
  hidden: false,
};

type Answer = {
  status: string;
  version?: string;
  value?: { id: string; shelf: ShelfData };
  problems?: { path: string }[];
};

describe.skipIf(skipReason !== "")("the shelf in the database", () => {
  let server: postgres.Sql;
  let database: Database;
  let post: (value: unknown, version?: string | null) => Promise<Answer>;

  beforeAll(async () => {
    server = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await server.unsafe(`create database ${scratch}`);
    const { username, password } = new URL(adminUrl);
    const env = {
      DATABASE_URL_LOCAL: urlFor(decodeURIComponent(username), decodeURIComponent(password)),
      WEB_READER_PASSWORD: passwords.web_reader,
      INDEXER_PASSWORD: passwords.indexer,
      OWNER_ADMIN_PASSWORD: passwords.owner_admin,
    };
    migrate(
      { run: realRun, env, dotenv: () => ({}), now: () => new Date(), root, log: () => {} },
      "local",
      "packages/db/migrations",
    );
    database = createDatabase(() => urlFor("owner_admin", passwords.owner_admin));
    await database((c) => c.sql`insert into profile (name) values ('Sample Person')`);
    const route = shelfRoute({ database });
    post = async (value, version = null) => {
      const response = await route(
        new Request("http://admin.localhost/shelf/save", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ save: randomUUID(), version, value }),
        }),
      );
      return (await response.json()) as Answer;
    };
  }, 120_000);

  beforeEach(async () => {
    await database((c) => c.sql`delete from media_entries`);
  });

  afterAll(async () => {
    await closeAll();
    await server.unsafe(`drop database if exists ${scratch} with (force)`);
    await server.end({ timeout: 1 });
  });

  const owner = <T>(use: Parameters<Database>[0]) => database(use) as Promise<T>;
  const shelf = async () => (await readShelf(database)).entries;
  const states = async () => (await shelf()).map((item) => [item.fields.title, item.state]);
  const named = async (title: string) =>
    (await shelf()).find((item) => item.fields.title === title) as ShelfItem;

  async function add(title: string, over: object = {}): Promise<ShelfItem> {
    const answer = await post({ ...ENTRY, title, ...over });
    expect(answer.status).toBe("saved");
    return named(title);
  }

  async function reveal(title: string): Promise<void> {
    const item = await named(title);
    await post({ op: "save", id: item.id, ...item.fields, hidden: false }, item.version);
  }

  const publish = () =>
    owner(async (c) => {
      const { snapshots, problems } = await readWorking(c);
      const released = await release(c, diff(snapshots, await readLive(c), problems), null);
      expect(released).toMatchObject({ ok: true });
    });

  test("a new entry is stored as the drawer chose, and the answer says so", async () => {
    for (const [hidden, state] of [
      [true, "hidden"],
      [false, "new"],
    ] as const) {
      await owner((c) => c.sql`delete from media_entries`);
      const answer = await post({ ...ENTRY, hidden });
      expect(answer.status).toBe("saved");
      const [item] = answer.value?.shelf.entries ?? [];
      expect(item).toMatchObject({ id: answer.value?.id, state });
      expect(item?.fields.hidden).toBe(hidden);
      expect(item?.version).toBe(answer.version as string);
      const [event] = await owner<{ action: string; subject_id: string; detail: object }[]>(
        (c) => c.sql`select action, subject_id, detail from audit_events order by id desc limit 1`,
      );
      expect(event).toEqual({
        action: "media.save",
        subject_id: answer.value?.id as string,
        detail: { kind: "book", position: 0, hidden },
      });
    }
  });

  test("a text that is too long is not stored and leaves the stored entry alone", async () => {
    const long = { creator: "c".repeat(301), note: "n".repeat(2001) };
    const refused = await post({ ...ENTRY, ...long });
    expect(refused.problems?.map((problem) => problem.path)).toEqual(["creator", "note"]);
    expect(await shelf()).toEqual([]);

    const kept = await add("Kept", { note: "n".repeat(2000), creator: "c".repeat(300) });
    const edit = { op: "save", id: kept.id, ...kept.fields, title: "t".repeat(301) };
    expect((await post(edit, kept.version)).status).toBe("invalid");
    expect(await shelf()).toEqual([kept]);
  });

  test("an entry with a wrong field is not stored", async () => {
    const answer = await post({ ...ENTRY, title: "" });
    expect(answer.status).toBe("invalid");
    expect(answer.problems?.map((problem) => problem.path)).toEqual(["title"]);
    expect(await shelf()).toEqual([]);
  });

  test("says new, live, edited and leaving as each save changes what visitors would get", async () => {
    await add("One");
    await reveal("One");
    expect(await states()).toEqual([["One", "new"]]);
    await publish();
    expect(await states()).toEqual([["One", "live"]]);
    const live = await named("One");
    const edited = await post(
      { op: "save", id: live.id, ...live.fields, note: "Worth it" },
      live.version,
    );
    expect(edited.value?.shelf.entries[0]?.state).toBe("edited");
    const next = await named("One");
    const hidden = await post(
      { op: "save", id: next.id, ...next.fields, hidden: true },
      next.version,
    );
    expect(hidden.value?.shelf.entries[0]?.state).toBe("leaving");
  });

  test("names why an entry cannot be read", async () => {
    await add("Long note");
    await reveal("Long note");
    await owner((c) => c.sql`update media_entries set note = ${"x".repeat(2001)}`);
    const [item] = await shelf();
    expect(item?.state).toBe("unreadable");
    expect(item?.reason).toContain("Note must be");
  });

  test("refuses to write over a newer save, and an entry that is gone", async () => {
    const first = await add("One");
    const value = { op: "save", id: first.id, ...first.fields };
    expect((await post({ ...value, note: "from one tab" }, first.version)).status).toBe("saved");
    const late = await post({ ...value, note: "from the other" }, first.version);
    expect(late.status).toBe("conflict");
    expect((await named("One")).fields.note).toBe("from one tab");
    expect((await post(value)).status).toBe("invalid");
    await owner((c) => c.sql`delete from media_entries`);
    expect((await post(value, late.version)).status).toBe("not_found");
  });

  test("removes the working row, once, and refuses a remove of a newer row", async () => {
    const item = await add("One");
    await post({ op: "save", id: item.id, ...item.fields, note: "newer" }, item.version);
    expect((await post({ op: "remove", id: item.id }, item.version)).status).toBe("conflict");
    expect(await shelf()).toHaveLength(1);
    const now = await named("One");
    const removed = await post({ op: "remove", id: now.id }, now.version);
    expect(removed.status).toBe("saved");
    expect(removed.value?.shelf.entries).toEqual([]);
    expect((await post({ op: "remove", id: now.id }, now.version)).status).toBe("saved");
    const [event] = await owner<{ n: number }[]>(
      (c) => c.sql`select count(*)::int as n from audit_events where action = 'media.remove'`,
    );
    expect(event?.n).toBe(1);
  });

  test("a move that changes nothing marks nothing as edited", async () => {
    await add("One");
    await add("Two");
    await reveal("One");
    await reveal("Two");
    await publish();
    const before = await shelf();
    const [top, next] = before as [ShelfItem, ShelfItem];
    const answer = await post({ op: "move", id: top.id, other: next.id, where: "before" });
    expect(answer.status).toBe("saved");
    expect(answer.version).toBe(top.version);
    expect(await shelf()).toEqual(before);
    expect((await states()).map(([, state]) => state)).toEqual(["live", "live"]);
  });

  test("a move out of a tie goes one place, edits one entry and answers its version", async () => {
    for (const title of ["One", "Two", "Three"]) {
      await add(title);
      await reveal(title);
    }
    await publish();
    expect((await shelf()).map((item) => item.fields.title)).toEqual(["Three", "Two", "One"]);
    const answer = await post({
      op: "move",
      id: (await named("One")).id,
      other: (await named("Two")).id,
      where: "before",
    });
    expect(answer.status).toBe("saved");
    expect((await shelf()).map((item) => item.fields.title)).toEqual(["Three", "One", "Two"]);
    expect((await states()).filter(([, state]) => state === "edited")).toHaveLength(1);
    expect(answer.value?.shelf.entries).toEqual(await shelf());
    expect(answer.version).toBe((await named("One")).version);
  });

  test("a move beside an entry that is gone changes nothing", async () => {
    const item = await add("One");
    const answer = await post({ op: "move", id: item.id, other: "999999", where: "before" });
    expect(answer.status).toBe("not_found");
  });

  test("is read only as owner_admin", async () => {
    const web = connect("web_reader", {
      DATABASE_URL_WEB_READER: urlFor("web_reader", passwords.web_reader),
    });
    await expect(readShelf(async (use) => use(web))).rejects.toThrow("owner_admin");
    await web.close();
  });
});
