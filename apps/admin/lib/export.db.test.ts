import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { fromMarkdown } from "@myblog/blocks/from-markdown";
import { closeAll, connect } from "@myblog/db/client";
import { fillEveryTable } from "../../../scripts/fill-every-table.ts";
import { noLocalDatabase } from "../../../scripts/live-seed.ts";
import { createScratchDatabase, type Scratch } from "../../../scripts/scratch-db.ts";
import { createDatabase, type Database } from "./database.ts";
import { EXPORTED, ExportTooLarge, LEFT_OUT, writeExport } from "./export.ts";
import { downloadRoute } from "./export-download.ts";

const skipReason = await noLocalDatabase();
if (skipReason !== "" && process.env.REQUIRE_DB === "1") {
  throw new Error(`export.db.test.ts: ${skipReason}`);
}

/** The files of a tar.gz, by name. It reads only the ustar fields the writer sets. */
function unpack(archive: Buffer): Map<string, Buffer> {
  const tar = gunzipSync(archive);
  const files = new Map<string, Buffer>();
  const text = (from: number, length: number) =>
    tar
      .subarray(from, from + length)
      .toString("utf8")
      .replace(/\0.*$/s, "");
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const size = Number.parseInt(text(at + 124, 12), 8);
    const prefix = text(at + 345, 155);
    const name = prefix === "" ? text(at, 100) : `${prefix}/${text(at, 100)}`;
    files.set(name, tar.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

const SECRET = `sentinel-${randomBytes(12).toString("hex")}`;

describe.skipIf(skipReason !== "")("download everything", () => {
  let scratch: Scratch;
  let database: Database;
  let dir: string;
  let files: Map<string, Buffer>;
  const late = "written-during-the-export";
  const json = (name: string) => JSON.parse(files.get(name)?.toString("utf8") ?? "null");

  beforeAll(async () => {
    scratch = createScratchDatabase(`export_${randomBytes(6).toString("hex")}`);
    await fillEveryTable(scratch);
    const url = scratch.urlFor("owner_admin");
    database = createDatabase(() => url);
    dir = mkdtempSync(join(tmpdir(), "export-test-"));
    mkdirSync(join(dir, "secrets"));
    writeFileSync(join(dir, "secrets/connections.json"), JSON.stringify({ token: SECRET }));
    const other = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: url });
    let wrote = false;
    const file = join(dir, "everything.tar.gz");
    await database((c) =>
      writeExport(c, file, {
        onEntry: async (path) => {
          if (wrote || !path.startsWith("data/")) return;
          wrote = true;
          await other.sql`insert into contact_links (kind, label, url)
            values ('web', ${late}, 'https://late.example/')`;
        },
      }),
    );
    await other.close();
    files = unpack(readFileSync(file));
  }, 120_000);

  afterAll(async () => {
    await closeAll();
    scratch?.drop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  test("every table is either exported or left out for a stated reason", async () => {
    const tables = await database(
      (c) => c.sql<{ name: string }[]>`
        select tablename as name from pg_tables where schemaname = 'public'`,
    );
    const known = [...EXPORTED, ...Object.keys(LEFT_OUT)];
    expect(known.sort()).toEqual(tables.map((row) => row.name).sort());
  });

  test("each essay is there as Markdown that reads back and as the stored row", async () => {
    const essays = await database(
      (c) => c.sql<{ slug: string; body: unknown; title: string }[]>`
        select slug, title, body from articles order by slug`,
    );
    expect(essays.length).toBeGreaterThan(0);
    for (const essay of essays) {
      const stored = json(`essays/${essay.slug}.json`);
      expect(stored.body).toEqual(essay.body);
      const markdown = files.get(`essays/${essay.slug}.md`)?.toString("utf8") ?? "";
      expect(markdown).toContain(`title: ${JSON.stringify(essay.title)}`);
      expect(fromMarkdown(markdown.replace(/^---\n[\s\S]*?\n---\n\n/, "")).doc).toBeDefined();
    }
    const all = essays.map((essay) => json(`essays/${essay.slug}.json`));
    expect(all.flatMap((essay) => essay.article_sources).length).toBeGreaterThan(0);
    expect(all.flatMap((essay) => essay.article_notes).length).toBeGreaterThan(0);
    expect(all.flatMap((essay) => essay.article_updates).length).toBeGreaterThan(0);
    expect([...files.keys()].filter((name) => name.includes("/history-")).length).toBe(1);
  });

  test("the other writing is there as JSON, a row for a row", async () => {
    for (const table of [
      "profile",
      "contact_links",
      "resume_entries",
      "media_entries",
      "projects",
      "repositories",
      "settings",
      "notes_unfinished",
      "persona_versions",
      "persona_facts",
      "pages",
    ]) {
      const [row] = await database((c) =>
        c.sql.unsafe<{ count: string }[]>(`select count(*) from public.${table}`),
      );
      const late_rows = table === "contact_links" ? 1 : 0;
      expect([table, json(`data/${table}.json`).length]).toEqual([
        table,
        Number(row?.count) - late_rows,
      ]);
    }
  });

  test("images and résumé PDFs are files with the stored bytes", async () => {
    const blobs = await database(
      (c) => c.sql<{ hash: string; mime: string; bytes: Buffer }[]>`select * from blobs`,
    );
    for (const blob of blobs) {
      const name =
        blob.mime === "image/png" ? `images/${blob.hash}.png` : `images/${blob.hash}.pdf`;
      expect(files.get(name)?.equals(blob.bytes)).toBe(true);
    }
    const pdfs = await database(
      (c) => c.sql<{ id: string; content: Buffer }[]>`
        select id::text as id, content from resume_pdfs`,
    );
    expect(pdfs.length).toBeGreaterThan(0);
    for (const pdf of pdfs) {
      expect(files.get(`resume/${pdf.id}.pdf`)?.equals(pdf.content)).toBe(true);
    }
  });

  test("all of it is from one moment", () => {
    const labels = json("data/contact_links.json").map((row: { label: string }) => row.label);
    expect(labels).not.toContain(late);
  });

  test("no password, password hash or connection secret is in it", async () => {
    const verifiers = await (async () => {
      const root = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: scratch.urlFor() });
      const rows = await root.sql<{ verifier: string }[]>`
        select rolpassword as verifier from pg_authid where rolpassword is not null`;
      await root.close();
      return rows.map((row) => row.verifier);
    })();
    const secrets = [
      SECRET,
      process.env.DB_PASSWORD,
      process.env.OWNER_ADMIN_PASSWORD,
      process.env.WEB_READER_PASSWORD,
      process.env.INDEXER_PASSWORD,
      "SCRAM-SHA-256",
      ...verifiers,
    ].filter((value): value is string => Boolean(value));
    expect(verifiers.length).toBeGreaterThan(0);
    for (const [name, bytes] of files) {
      const held = secrets.filter((secret) => bytes.includes(secret) || name.includes(secret));
      expect([name, held.length]).toEqual([name, 0]);
    }
  });

  test("an export over the limit is refused and leaves no file", async () => {
    const file = join(dir, "too-large.tar.gz");
    await expect(database((c) => writeExport(c, file, { limitBytes: 1000 }))).rejects.toThrow(
      ExportTooLarge,
    );
    expect(() => readFileSync(file)).toThrow();
  });

  test("the download is one attachment, and a refusal leads back to the tab", async () => {
    const good = await downloadRoute({ database })();
    expect(good.status).toBe(200);
    expect(good.headers.get("content-type")).toBe("application/gzip");
    expect(good.headers.get("content-disposition")).toMatch(
      /^attachment; filename="myblog-everything-\d{4}-\d{2}-\d{2}\.tar\.gz"$/,
    );
    const bytes = Buffer.from(await good.arrayBuffer());
    expect(String(bytes.length)).toBe(good.headers.get("content-length") as string);
    expect(unpack(bytes).has("README.txt")).toBe(true);

    const refused = await downloadRoute({ database, limitBytes: 1000, log: () => {} })();
    expect(refused.status).toBe(303);
    expect(refused.headers.get("location")).toBe("/settings/data?download=too-large");
  });
});
