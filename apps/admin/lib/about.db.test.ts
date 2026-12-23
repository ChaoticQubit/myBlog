import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { closeAll } from "@myblog/db/client";
import { diff } from "@myblog/site/diff";
import { readLive } from "@myblog/site/live";
import { release } from "@myblog/site/release";
import { readWorking } from "@myblog/site/working";
import type { AboutData, ContactRow, EntryRow } from "@myblog/ui/admin/AboutScreen";
import postgres from "postgres";
import { migrate, realRun } from "../../../scripts/db.ts";
import { aboutRoute, readAbout } from "./about.ts";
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
  throw new Error(`about.db.test.ts: ${skipReason}`);
}

const scratch = `about_${randomBytes(6).toString("hex")}`;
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
  value?: { ids: Record<string, string> };
  problems?: { path: string; reason: string }[];
};

const contact = (over: Partial<ContactRow> = {}): ContactRow => ({
  key: "c1",
  id: null,
  kind: "web",
  label: "Sample site",
  url: "https://site.example/",
  public: true,
  ...over,
});

const entry = (over: Partial<EntryRow> = {}): EntryRow => ({
  key: "e1",
  id: null,
  kind: "role",
  title: "Sample role",
  organization: "Sample Works",
  start: "2020",
  end: "present",
  description: "Built sample things.",
  evidence: [{ key: "v1", label: "Sample proof", href: "https://proof.example/" }],
  ...over,
});

const paragraph = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

describe.skipIf(skipReason !== "")("About you in the database", () => {
  let server: postgres.Sql;
  let database: Database;
  let send: (value: unknown, version: string | null) => Promise<Answer>;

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
    const route = aboutRoute({ database });
    send = async (value, version) => {
      const response = await route(
        new Request("http://admin.localhost/about/save", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ save: randomUUID(), version, value }),
        }),
      );
      return (await response.json()) as Answer;
    };
  }, 120_000);

  beforeEach(async () => {
    await database(async (c) => {
      await c.sql`delete from profile`;
      await c.sql`delete from contact_links where true`;
      await c.sql`delete from resume_entries where true`;
      await c.sql`delete from resume_pdfs`;
    });
  });

  afterAll(async () => {
    await closeAll();
    await server.unsafe(`drop database if exists ${scratch} with (force)`);
    await server.end({ timeout: 1 });
  });

  const read = (): Promise<AboutData> => readAbout(database);
  const named = async (name = "Sample Person") => {
    const { who } = await read();
    return send({ part: "who", name, shortBio: "" }, who.version);
  };
  const stored = <T>(query: (sql: postgres.Sql) => Promise<T>) =>
    database((c) => query(c.sql as unknown as postgres.Sql));

  test("nothing filled in reads as empty parts, each with a version", async () => {
    const data = await read();
    expect(data.who).toMatchObject({ name: "", shortBio: "" });
    expect(data.intro.longBio).toBe("");
    expect(data.links.rows).toEqual([]);
    expect(data.contacts.rows).toEqual([]);
    expect(data.entries.rows).toEqual([]);
    expect(data.files).toEqual([]);
    expect(data.text.content).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
    for (const part of [data.who, data.intro, data.links, data.text, data.contacts, data.entries]) {
      expect(part.version).not.toBe("");
    }
  });

  test("each part of the profile saves alone and leaves the others' versions standing", async () => {
    const before = await read();
    expect(
      (
        await send(
          { part: "who", name: "Sample Person", shortBio: "Builds samples." },
          before.who.version,
        )
      ).status,
    ).toBe("saved");
    expect(
      (await send({ part: "intro", longBio: "A longer story." }, before.intro.version)).status,
    ).toBe("saved");
    const rows = [{ key: "l1", label: "GitHub", url: "https://github.example/sample" }];
    expect((await send({ part: "links", rows }, before.links.version)).status).toBe("saved");
    expect(
      (await send({ part: "text", content: paragraph("About words.") }, before.text.version))
        .status,
    ).toBe("saved");
    const data = await read();
    expect(data.who).toMatchObject({ name: "Sample Person", shortBio: "Builds samples." });
    expect(data.intro.longBio).toBe("A longer story.");
    expect(data.links.rows.map(({ label, url }) => ({ label, url }))).toEqual([
      { label: "GitHub", url: "https://github.example/sample" },
    ]);
    expect(data.text.content).toMatchObject(paragraph("About words."));
  });

  test("an emptied bio is stored as nothing", async () => {
    await named();
    const at = await read();
    await send({ part: "intro", longBio: "Words." }, at.intro.version);
    await send({ part: "intro", longBio: "  " }, (await read()).intro.version);
    const [row] = await stored((sql) => sql`select short_bio, long_bio from profile`);
    expect(row).toEqual({ short_bio: null, long_bio: null });
  });

  test("a second tab gets a conflict and nothing is overwritten", async () => {
    const seen = (await read()).who.version;
    await named("First Person");
    const answer = await send({ part: "who", name: "Second Person", shortBio: "" }, seen);
    expect(answer.status).toBe("conflict");
    expect((await read()).who.name).toBe("First Person");
    const again = await send({ part: "who", name: "Second Person", shortBio: "" }, answer.version!);
    expect(again.status).toBe("saved");
    expect((await read()).who.name).toBe("Second Person");
  });

  test("before a name exists the other parts say to write it first", async () => {
    const at = await read();
    for (const [value, version] of [
      [{ part: "intro", longBio: "Words." }, at.intro.version],
      [{ part: "text", content: paragraph("Words.") }, at.text.version],
      [
        { part: "links", rows: [{ key: "l", label: "A", url: "https://a.example/" }] },
        at.links.version,
      ],
    ] as const) {
      const answer = await send(value, version);
      expect(answer.status).toBe("invalid");
      expect(answer.problems?.[0]?.reason).toContain("Write your name");
    }
    expect(
      (await send({ part: "who", name: " ", shortBio: "One line." }, at.who.version)).problems,
    ).toEqual([{ path: "name", reason: expect.stringContaining("Write your name") }]);
  });

  test("refused values name their field and store nothing", async () => {
    await named();
    const at = await read();
    const links = await send(
      { part: "links", rows: [{ key: "l1", label: "Sample", url: "http://plain.example/" }] },
      at.links.version,
    );
    expect(links.problems).toEqual([
      { path: "l1.url", reason: "A link must start with https://." },
    ]);
    const contacts = await send(
      {
        part: "contacts",
        rows: [contact({ key: "a", url: "ftp://x" }), contact({ key: "b", label: "" })],
      },
      at.contacts.version,
    );
    expect(contacts.problems?.map((each) => each.path)).toEqual(["a.url", "b.label"]);
    const email = await send(
      { part: "contacts", rows: [contact({ key: "m", kind: "email", url: "mailto:nobody" })] },
      at.contacts.version,
    );
    expect(email.problems?.[0]?.reason).toContain("email address");
    const entries = await send(
      {
        part: "entries",
        rows: [
          entry({
            title: "",
            start: "June",
            end: "2024-13",
            evidence: [{ key: "v", label: "Proof", href: "http://plain.example/" }],
          }),
        ],
      },
      at.entries.version,
    );
    expect(entries.problems?.map((each) => each.path).sort()).toEqual([
      "e1.end",
      "e1.evidence.v.href",
      "e1.start",
      "e1.title",
    ]);
    expect((await read()).entries.rows).toEqual([]);
    expect((await read()).contacts.rows).toEqual([]);
  });

  test("the limits of the lists are kept", async () => {
    await named();
    const at = await read();
    const links = Array.from({ length: 11 }, (_, i) => ({
      key: `l${i}`,
      label: "A",
      url: "https://a.example/",
    }));
    expect((await send({ part: "links", rows: links }, at.links.version)).status).toBe("invalid");
    const many = Array.from({ length: 21 }, (_, i) => contact({ key: `c${i}` }));
    expect((await send({ part: "contacts", rows: many }, at.contacts.version)).status).toBe(
      "invalid",
    );
  });

  test("an edit keeps a row's id, leaves the others untouched and removes what is gone", async () => {
    await named();
    const first = await send(
      { part: "contacts", rows: [contact({ key: "a" }), contact({ key: "b", label: "Other" })] },
      (await read()).contacts.version,
    );
    const ids = first.value!.ids;
    const before = await stored(
      (sql) => sql`select id::text, updated_at::text from contact_links order by position`,
    );
    const rows = (await read()).contacts.rows;
    const changed = await send(
      { part: "contacts", rows: [{ ...rows[0]!, label: "Renamed" }, rows[1]!] },
      first.version!,
    );
    expect(changed.status).toBe("saved");
    const after = await stored(
      (sql) => sql`select id::text, updated_at::text from contact_links order by position`,
    );
    expect(after.map((row) => row.id)).toEqual([ids.a!, ids.b!]);
    expect(after[1]).toEqual(before[1]!);
    expect(after[0]).not.toEqual(before[0]!);
    await send(
      { part: "contacts", rows: [rows[1]!, contact({ key: "n", label: "", url: "" })] },
      changed.version!,
    );
    expect((await read()).contacts.rows.map((row) => row.id)).toEqual([ids.b!]);
  });

  test("résumé entries keep their fields, order and evidence", async () => {
    await named();
    const saved = await send(
      {
        part: "entries",
        rows: [
          entry(),
          entry({
            key: "e2",
            title: "Second",
            kind: "skill",
            organization: "",
            start: "",
            end: "",
            description: "",
            evidence: [],
          }),
        ],
      },
      (await read()).entries.version,
    );
    expect(saved.status).toBe("saved");
    const [one, two] = (await read()).entries.rows;
    expect(one).toMatchObject({ title: "Sample role", start: "2020", end: "present" });
    expect(one!.evidence.map((each) => each.href)).toEqual(["https://proof.example/"]);
    await send({ part: "entries", rows: [two!, one!] }, saved.version!);
    expect((await read()).entries.rows.map((row) => row.title)).toEqual(["Second", "Sample role"]);
  });

  test("an old evidence link that the site accepts does not block other edits", async () => {
    await named();
    await stored(
      (sql) => sql`insert into resume_entries (kind, title, evidence)
      values ('role', 'Imported', '[{"label":"Essay","href":"/writing/sample"}, {"label":"Old","href":"http://old.example/"}]'::jsonb)`,
    );
    const { rows, version } = (await read()).entries;
    const answer = await send(
      { part: "entries", rows: [{ ...rows[0]!, title: "Renamed" }] },
      version,
    );
    expect(answer.status).toBe("saved");
  });

  test("footnotes and bad content are refused in the About page text", async () => {
    await named();
    const { version } = (await read()).text;
    const bad = await send({ part: "text", content: { type: "nonsense" } }, version);
    expect(bad.problems?.[0]?.path).toBe("text");
  });

  test("a stored résumé file is listed with the day it arrived", async () => {
    await stored(
      (sql) => sql`insert into resume_pdfs (filename, content, pages, sanitized)
        values ('sample.pdf', ${Buffer.from("%PDF-1.7 sample")}, 1, true)`,
    );
    expect((await read()).files).toEqual([
      expect.objectContaining({
        filename: "sample.pdf",
        pages: 1,
        active: false,
        used: false,
        checked: true,
        uploadedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      }),
    ]);
  });

  test("what is saved is what goes live", async () => {
    await named("Live Person");
    const at = await read();
    await send({ part: "intro", longBio: "A longer story." }, at.intro.version);
    await send({ part: "text", content: paragraph("About words.") }, at.text.version);
    await send(
      { part: "links", rows: [{ key: "l", label: "GitHub", url: "https://github.example/s" }] },
      at.links.version,
    );
    await send(
      {
        part: "contacts",
        rows: [
          contact({ key: "m", kind: "email", label: "Email", url: "mailto:hello@site.example" }),
          contact({ key: "h", label: "Hidden", public: false }),
        ],
      },
      at.contacts.version,
    );
    await send({ part: "entries", rows: [entry()] }, at.entries.version);
    const live = await database(async (c) => {
      const { snapshots, problems } = await readWorking(c);
      expect(problems).toEqual([]);
      const released = await release(c, diff(snapshots, await readLive(c), problems), null);
      expect(released).toMatchObject({ ok: true });
      return c.sql<{ kind: string; data: unknown }[]>`
        select kind, data from public_items order by kind`;
    });
    const of = (kind: string) => live.filter((row) => row.kind === kind).map((row) => row.data);
    expect(of("profile")).toEqual([
      expect.objectContaining({
        name: "Live Person",
        longBio: "A longer story.",
        handles: [{ label: "GitHub", url: "https://github.example/s" }],
      }),
    ]);
    expect(of("contact")).toEqual([expect.objectContaining({ url: "mailto:hello@site.example" })]);
    expect(of("resume")).toEqual([
      expect.objectContaining({ title: "Sample role", organization: "Sample Works" }),
    ]);
  });

  test("a database that does not answer is an unexpected answer, never a thrown error", async () => {
    const down = createDatabase(() => "postgres://owner_admin:x@127.0.0.1:1/none");
    const route = aboutRoute({ database: down, log: () => {} });
    const response = await route(
      new Request("http://admin.localhost/about/save", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          save: randomUUID(),
          version: "x",
          value: { part: "who", name: "A", shortBio: "" },
        }),
      }),
    );
    expect(((await response.json()) as Answer).status).toBe("unexpected");
  });
});
