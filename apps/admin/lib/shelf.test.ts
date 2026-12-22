import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { type Connection, closeAll, connect, type Env } from "@myblog/db/client";
import { SESSION_TITLE_MAX, snapshotShelf } from "@myblog/ui/lib/shelf";
import * as fc from "fast-check";
import { migrate, realRun } from "../../../scripts/db.ts";
import { appendShelfSnapshot, assembleSource } from "./essays.ts";
import { MAX_POSITION } from "./github-sync.ts";
import {
  listMedia,
  listPublicMedia,
  type MediaInput,
  parseMedia,
  parseShelfRequest,
  reorder,
  saveMedia,
  snapshotExtra,
} from "./shelf.ts";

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
  version: "2026-01-01 00:00:00+00",
};

function reason(input: Partial<MediaInput>): string {
  const result = parseMedia({ ...GOOD, ...input });
  return result.ok ? "" : result.reason;
}

describe("snapshotExtra", () => {
  const book = {
    id: 1,
    kind: "book" as const,
    title: "Current",
    creator: null,
    url: null,
    note: null,
    startedOn: null,
    finishedOn: null,
    position: 0,
  };

  test("with nothing current it refuses and the existing session stays", () => {
    const extra = "session:\n  book: Old\n";
    expect(snapshotExtra(extra, [])).toMatchObject({ ok: false });
    expect(snapshotExtra(extra, [{ ...book, finishedOn: "2026-01-01" }])).toMatchObject({
      ok: false,
    });
  });

  test("with a current entry it stores the title", () => {
    const result = snapshotExtra("", [book]);
    expect(result.ok && result.extra).toContain("book: Current");
  });

  test("one overlong title is clipped and never blocks the other kinds", () => {
    const result = snapshotExtra("", [
      { ...book, title: "z".repeat(300) },
      { ...book, id: 2, kind: "film", title: "Short film" },
    ]);
    expect(result.ok && result.extra).toContain("film: Short film");
    expect(result.ok && result.extra).toContain("\u2026");
  });
});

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

  test("a Hidden value other than the checkbox value is refused with 400, never read as public", () => {
    for (const hidden of ["true", "off", "", "ON", "1", ["on"], 1, true]) {
      const result = parseMedia({ ...GOOD, hidden });
      expect(result).toMatchObject({ ok: false, status: 400 });
    }
  });

  test("an edit without a well formed version is refused with 400, a new entry needs none", () => {
    for (const version of [null, undefined, "", "yesterday", "2026-01-01", 5]) {
      expect(parseMedia({ ...GOOD, id: "4", version })).toMatchObject({ ok: false, status: 400 });
    }
    expect(parseMedia({ ...GOOD, id: "4", version: "2026-12-19 10:11:12.123456+00" }).ok).toBe(
      true,
    );
    expect(parseMedia({ ...GOOD, id: "", version: null }).ok).toBe(true);
  });

  test("the link is parsed as a URL, stored as its href, and refuses hidden characters", () => {
    const stored = (url: string) => {
      const result = parseMedia({ ...GOOD, url });
      return result.ok ? result.value.url : null;
    };
    expect(stored("HTTPS://Example.COM")).toBe("https://example.com/");
    expect(stored("https://example.com/a%20b?x=1#y")).toBe("https://example.com/a%20b?x=1#y");
    expect(stored("https://")).toBeNull();
    expect(stored("https:///x")).toBe("https://x/");
    for (const bad of [
      "https://example.com/\u0001",
      "https://example.com/\u001f",
      "https://example.com/\u007f",
      "https://example.com/\u0085",
      "https://example.com/\u009f",
      "https://example.com/\u202a",
      "https://example.com/\u202e",
      "https://example.com/\u2066",
      "https://example.com/\u2069",
      "https://exa\u200bmple.com/",
      "https://exa\u200cmple.com/",
      "https://exa\u200dmple.com/",
      "https://example.com/\ufeff",
      "https://example.com/\ta",
      "https://exam\nple.com/",
      "https://example.com/\u00a0",
      "https://example.com/\u3000",
    ]) {
      expect(reason({ url: bad })).toContain("https");
    }
  });

  test("dates are real calendar dates from year 1, the position a plain decimal integer", () => {
    for (const startedOn of ["0000-01-01", "2026-13-01", "2026-00-10", "2025-02-29", "26-01-01"]) {
      expect(reason({ startedOn })).toContain("YYYY-MM-DD");
    }
    expect(reason({ startedOn: "0001-01-01" })).toBe("");
    expect(reason({ startedOn: "2024-02-29" })).toBe("");
    for (const position of ["1e2", " 5", "5 ", "+5", "5.0", "0x10", "\u0663", "00000", "-0"]) {
      expect(reason({ position })).toContain("position");
    }
    expect(reason({ position: "0" })).toBe("");
    expect(reason({ position: "9999" })).toBe("");
    expect(reason({ position: "0007" })).toBe("");
    for (const id of ["1e2", "01", "-3", "1.5", " 4"]) {
      expect(reason({ id, version: GOOD.version })).toContain("unknown");
    }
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

  test("a long title is refused, never cut", () => {
    expect(reason({ title: "a".repeat(301) })).toBe("the title can be at most 300 characters");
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

  const versionOf = async (id: number | undefined) =>
    (await listMedia(admin)).find((row) => row.id === id)?.version;

  const publicTitles = async () =>
    (await web.sql`select title from public_media`).map((row) => row.title as string);

  test("a new entry starts hidden and appears on the public view once shown", async () => {
    expect(await saveMedia(admin, { ...GOOD, hidden: null })).toEqual({ ok: true });
    expect(await publicTitles()).toEqual([]);
    const [row] = await listMedia(admin);
    expect(row?.hidden).toBe(true);
    expect(
      await saveMedia(admin, { ...GOOD, id: String(row?.id), version: row?.version, hidden: null }),
    ).toEqual({ ok: true });
    expect(await publicTitles()).toEqual(["Sample title"]);
    await saveMedia(admin, {
      ...GOOD,
      id: String(row?.id),
      version: await versionOf(row?.id),
      hidden: "on",
    });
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
        version: row.version,
        title: row.title,
        position: String(row.position),
        hidden: null,
      });
    }
    expect(await publicTitles()).toEqual(["A", "B", "C"]);
    expect((await listMedia(admin)).map((row) => row.title)).toEqual(["A", "B", "C"]);
    const c = (await listMedia(admin)).find((row) => row.title === "C");
    await saveMedia(admin, {
      ...GOOD,
      id: String(c?.id),
      version: c?.version,
      title: "C",
      position: "5",
      hidden: null,
    });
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
    await saveMedia(admin, {
      ...GOOD,
      id: String(row?.id),
      version: row?.version,
      title: "Before",
      hidden: null,
    });
    const snapshot = snapshotShelf(await listPublicMedia(admin));
    await saveMedia(admin, {
      ...GOOD,
      id: String(row?.id),
      version: await versionOf(row?.id),
      title: "After",
      hidden: null,
    });
    expect(snapshot).toEqual({ book: "Before" });
    await saveMedia(admin, { ...GOOD, title: "Hidden one", kind: "film" });
    expect(snapshotShelf(await listPublicMedia(admin))).toEqual({ book: "After" });
    expect(snapshotShelf(await listPublicMedia(admin))).toEqual({ book: "After" });
  });

  test("a stale form is refused with 409 and the stored row keeps the newer edit", async () => {
    await saveMedia(admin, { ...GOOD, version: null, title: "First", hidden: null });
    const [first] = await listMedia(admin);
    const shown = { ...GOOD, id: String(first?.id), version: first?.version };
    expect(await saveMedia(admin, { ...shown, title: "Second", hidden: null })).toEqual({
      ok: true,
    });
    const stale = await saveMedia(admin, { ...shown, title: "Third", hidden: null });
    expect(stale).toMatchObject({ ok: false, status: 409 });
    expect((await listMedia(admin)).map((row) => row.title)).toEqual(["Second"]);
    const [fresh] = await listMedia(admin);
    expect(fresh?.version).not.toBe(first?.version);
    expect(
      await saveMedia(admin, { ...shown, version: fresh?.version, title: "Third", hidden: null }),
    ).toEqual({ ok: true });
  });

  test("an unknown id is not a stale form", async () => {
    expect(
      await saveMedia(admin, { ...GOOD, id: "999", version: "2026-01-01 00:00:00+00" }),
    ).toEqual({
      ok: false,
      reason: "unknown entry",
    });
  });

  test("entries order by position, start date newest first, then numeric id newest first", async () => {
    for (let n = 1; n <= 11; n += 1) {
      await superSql`insert into media_entries (kind, title, private) values ('book', ${`T${n}`}, false)`;
    }
    await superSql`insert into media_entries (kind, title, private, started_on)
      values ('film', 'Dated old', false, '2026-01-01'), ('film', 'Dated new', false, '2026-06-01')`;
    const expected = [
      "Dated new",
      "Dated old",
      ...[11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => `T${n}`),
    ];
    expect(await publicTitles()).toEqual(expected);
    expect((await listMedia(admin)).map((row) => row.title)).toEqual(expected);
    expect((await listPublicMedia(admin)).map((row) => row.title)).toEqual(expected);
  });

  test("a link or date the parser accepts is accepted by the database", async () => {
    const urls = [
      "HTTPS://Example.COM",
      "https://example.com/a%20b?x=1#y",
      "https://münchen.example/ü",
    ];
    for (const url of urls) {
      const result = await saveMedia(admin, {
        ...GOOD,
        url,
        startedOn: "0001-01-01",
        hidden: null,
      });
      expect(result).toEqual({ ok: true });
    }
    expect((await listMedia(admin)).map((row) => row.url)).toEqual([
      "https://xn--mnchen-3ya.example/%C3%BC",
      "https://example.com/a%20b?x=1#y",
      "https://example.com/",
    ]);
  });

  test("a clipped snapshot title fits the essay session limit", async () => {
    await saveMedia(admin, { ...GOOD, title: "x".repeat(300), hidden: null });
    const [row] = await listMedia(admin);
    await saveMedia(admin, {
      ...GOOD,
      id: String(row?.id),
      version: row?.version,
      title: "x".repeat(300),
      hidden: null,
    });
    const snapshot = snapshotShelf(await listPublicMedia(admin));
    expect((snapshot.book ?? "").length).toBeLessThanOrEqual(SESSION_TITLE_MAX);
    const extra = appendShelfSnapshot("", snapshot);
    expect(() =>
      assembleSource({
        title: "T",
        slug: "t",
        summary: "S",
        tags: "",
        status: "draft",
        date: "2026-01-01",
        extra,
        body: "Body",
      }),
    ).not.toThrow();
  });

  test("the web reader cannot write the log", async () => {
    await expect(
      web.sql`insert into media_entries (kind, title) values ('book', 'x')`,
    ).rejects.toThrow();
  });
});

const SENT = {
  op: "save",
  id: null,
  kind: "book",
  title: "  Sample\nbook ",
  creator: "",
  url: "",
  note: "",
  startedOn: "2026-01-02",
  finishedOn: "",
  position: "0",
  hidden: true,
};

const problemsOf = (value: unknown) => {
  const parsed = parseShelfRequest(value);
  return parsed.ok ? [] : parsed.problems.map((problem) => problem.path);
};

describe("parseShelfRequest", () => {
  test("accepts a save and cleans its text with the form's own rules", () => {
    expect(parseShelfRequest(SENT)).toEqual({
      ok: true,
      data: {
        op: "save",
        id: null,
        fields: {
          kind: "book",
          title: "Sample book",
          creator: null,
          url: null,
          note: null,
          startedOn: "2026-01-02",
          finishedOn: null,
          position: 0,
          hidden: true,
        },
      },
    });
    expect(parseShelfRequest({ ...SENT, id: "12" })).toMatchObject({ data: { id: 12 } });
  });

  test("names every field that is wrong", () => {
    expect(problemsOf({ ...SENT, title: " " })).toEqual(["title"]);
    expect(problemsOf({ ...SENT, kind: "song" })).toEqual(["kind"]);
    expect(problemsOf({ ...SENT, position: "10000" })).toEqual(["position"]);
    expect(problemsOf({ ...SENT, position: "-1" })).toEqual(["position"]);
    expect(problemsOf({ ...SENT, url: "javascript:alert(1)" })).toEqual(["url"]);
    expect(problemsOf({ ...SENT, url: "http://example.com" })).toEqual(["url"]);
    expect(problemsOf({ ...SENT, url: "https://exa mple.com" })).toEqual(["url"]);
    expect(problemsOf({ ...SENT, startedOn: "2026-02-30" })).toEqual(["startedOn"]);
    expect(problemsOf({ ...SENT, finishedOn: "soon" })).toEqual(["finishedOn"]);
    expect(problemsOf({ ...SENT, finishedOn: "2026-01-01" })).toEqual(["finishedOn"]);
    expect(problemsOf({ ...SENT, hidden: "on" })).toEqual(["hidden"]);
    expect(problemsOf({ ...SENT, title: "", url: "nope" })).toEqual(["title", "url"]);
    expect(parseShelfRequest({ ...SENT, position: "" })).toMatchObject({
      problems: [{ reason: "Order must be 0 to 9999." }],
    });
  });

  test("keeps text as long as the public site can show", () => {
    const sent = {
      ...SENT,
      title: "t".repeat(300),
      creator: "c".repeat(300),
      note: "n".repeat(2000),
      url: `https://example.com/${"u".repeat(1980)}`,
    };
    expect(parseShelfRequest(sent)).toMatchObject({
      data: {
        fields: { title: sent.title, creator: sent.creator, note: sent.note, url: sent.url },
      },
    });
  });

  test("refuses a text that is too long at its field, naming the limit", () => {
    const refused = (over: object) => {
      const parsed = parseShelfRequest({ ...SENT, ...over });
      return parsed.ok ? [] : parsed.problems;
    };
    for (const [path, value, words] of [
      ["title", "t".repeat(301), "The title can be at most 300 characters."],
      ["creator", "c".repeat(301), "The maker can be at most 300 characters."],
      ["note", "n".repeat(2001), "The note can be at most 2000 characters."],
      [
        "url",
        `https://example.com/${"u".repeat(1981)}`,
        "The link can be at most 2000 characters.",
      ],
      [
        "url",
        `https://example.com/${"\u00e9".repeat(400)}`,
        "The link can be at most 2000 characters.",
      ],
    ] as const) {
      expect(refused({ [path]: value })).toEqual([{ path, reason: words }]);
    }
  });

  test("counts length as the public parser does, so an emoji counts twice", () => {
    expect(problemsOf({ ...SENT, title: "\u{1F600}".repeat(150) })).toEqual([]);
    expect(problemsOf({ ...SENT, title: "\u{1F600}".repeat(151) })).toEqual(["title"]);
  });

  test("accepts only the known operations with real entry ids", () => {
    for (const value of [null, "save", [], { op: "drop", id: "1" }, { ...SENT, id: "0" }]) {
      expect(parseShelfRequest(value).ok).toBe(false);
    }
    expect(parseShelfRequest({ ...SENT, id: 3 }).ok).toBe(false);
    expect(parseShelfRequest({ op: "remove", id: null }).ok).toBe(false);
    expect(parseShelfRequest({ op: "remove", id: "4" })).toEqual({
      ok: true,
      data: { op: "remove", id: 4 },
    });
    expect(parseShelfRequest({ op: "move", id: "4", other: "5", where: "before" })).toEqual({
      ok: true,
      data: { op: "move", id: 4, other: 5, where: "before" },
    });
    expect(parseShelfRequest({ op: "move", id: "4", other: "4", where: "before" }).ok).toBe(false);
    expect(parseShelfRequest({ op: "move", id: "4", other: "5", where: "on" }).ok).toBe(false);
  });
});

type Placed = { id: number; position: number; startedOn: string | null };

const inPublicOrder = (rows: readonly Placed[]) =>
  [...rows].sort(
    (a, b) =>
      a.position - b.position ||
      (b.startedOn ?? "").localeCompare(a.startedOn ?? "") ||
      b.id - a.id,
  );
const idsOf = (rows: readonly Placed[]) => rows.map((row) => row.id);
const placed = (id: number, position = 0, startedOn: string | null = null): Placed => ({
  id,
  position,
  startedOn,
});

describe("reorder", () => {
  const apply = (rows: readonly Placed[], changes: ReadonlyMap<number, number>) =>
    inPublicOrder(rows.map((row) => ({ ...row, position: changes.get(row.id) ?? row.position })));

  test("moves one place out of a tie by renumbering one entry", () => {
    const rows = [placed(3), placed(2), placed(1)];
    const changes = reorder(rows, 1, 2, "before");
    expect(idsOf(apply(rows, changes))).toEqual([3, 1, 2]);
    expect(changes.size).toBe(1);
  });

  test("changes the moved entry alone when there is room for it", () => {
    const rows = [placed(1, 0), placed(2, 5), placed(3, 10)];
    expect([...reorder(rows, 3, 2, "before")]).toEqual([[3, expect.any(Number)]]);
  });

  test("changes nothing for an entry already there", () => {
    const rows = [placed(3), placed(2), placed(1, 4)];
    expect(reorder(rows, 3, 2, "before").size).toBe(0);
    expect(reorder(rows, 1, 2, "after").size).toBe(0);
  });

  test("puts any entry beside any other, within the positions the table allows", () => {
    const entry = fc.record({
      position: fc.constantFrom(0, 1, 2, 9998, 9999),
      startedOn: fc.constantFrom(null, "2025-01-01", "2026-01-01"),
    });
    fc.assert(
      fc.property(
        fc.array(entry, { minLength: 2, maxLength: 12 }),
        fc.nat(),
        fc.nat(),
        fc.constantFrom("before" as const, "after" as const),
        (entries, a, b, where) => {
          const rows = inPublicOrder(entries.map((each, index) => ({ ...each, id: index + 1 })));
          const moved = rows[a % rows.length] as Placed;
          const others = rows.filter((row) => row !== moved);
          const other = others[b % others.length] as Placed;
          const wanted = idsOf(others);
          wanted.splice(wanted.indexOf(other.id) + (where === "after" ? 1 : 0), 0, moved.id);
          const changes = reorder(rows, moved.id, other.id, where);
          expect(idsOf(apply(rows, changes))).toEqual(wanted);
          for (const position of changes.values()) {
            expect(position >= 0 && position <= MAX_POSITION).toBe(true);
          }
        },
      ),
    );
  });

  test("trips when ties would need more positions than the table has", () => {
    const rows = Array.from({ length: 10_002 }, (_, index) => placed(index + 1));
    expect(() => reorder(rows, 1, 2, "after")).toThrow("more entries than positions");
  });

  test("trips on an entry that is not in the list", () => {
    expect(() => reorder([placed(1), placed(2)], 9, 1, "before")).toThrow("not in the list");
    expect(() => reorder([placed(1), placed(2)], 1, 1, "before")).toThrow("beside itself");
  });
});
