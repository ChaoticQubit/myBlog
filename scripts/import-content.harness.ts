import { afterAll, beforeAll, beforeEach } from "bun:test";
import { randomBytes } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Doc } from "../packages/blocks/src/model";
import { plainText } from "../packages/blocks/src/text";
import { renderEssay } from "../packages/content/src/render";
import { type Connection, closeAll, connect } from "../packages/db/src/client";
import { readWorking } from "../packages/site/src/working";
import { migrate, realRun } from "./db";
import { runImport } from "./import-content";

export const REPO = join(import.meta.dir, "..");
export const FIXTURES = join(REPO, "fixtures");
const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const passwords = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};

/**
 * The client pool for the superuser, which the role based factory has no name for.
 */
function superuser(url: string): Connection {
  return connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: url });
}

async function reachable(): Promise<string> {
  if (adminUrl === "") return "DATABASE_URL_LOCAL is not set";
  if (Object.values(passwords).includes("")) return "a role password is not set";
  const probe = superuser(adminUrl);
  try {
    await probe.sql`select 1`;
    return "";
  } catch (error) {
    return `database is not reachable: ${(error as Error).message}`;
  } finally {
    await probe.close();
  }
}

export const skipReason = await reachable();
if (skipReason !== "") {
  const message = `import-content.db.test.ts skipped: ${skipReason}. Start the stack and run bun run test:db.`;
  if (process.env.REQUIRE_DB === "1") throw new Error(message);
  console.warn(message);
}

const database = `importer_${randomBytes(6).toString("hex")}`;

export function urlFor(role?: "owner_admin"): string {
  const url = new URL(adminUrl);
  if (role !== undefined) {
    url.username = role;
    url.password = passwords[role];
  }
  url.pathname = `/${database}`;
  return url.toString();
}

export const TABLES = [
  "articles",
  "article_sources",
  "article_notes",
  "article_updates",
  "notes_unfinished",
  "profile",
  "resume_entries",
  "pages",
  "project_articles",
] as const;

let maintenance: Connection;
let owner: Connection;
export let sql: Connection["sql"];
const roots: string[] = [];

export async function run(from: string, write = true) {
  const lines: string[] = [];
  const summary = await runImport({
    from,
    write,
    env: { DATABASE_URL_OWNER_ADMIN: urlFor("owner_admin") },
    log: (line) => lines.push(line),
  });
  return { ...summary, output: lines.join("\n") };
}

/**
 * Every row the import can write, with the system column that changes on any write.
 */
export async function everything(): Promise<string> {
  const out: unknown[] = [];
  for (const table of TABLES) {
    const rows = await sql.unsafe(
      `select xmin::text as written, to_jsonb(t)::text as row from "${table}" t order by 2`,
    );
    out.push([table, [...rows]]);
  }
  const ledger = await sql`
    select xmin::text as written, value::text from settings where key = 'import_content'`;
  return JSON.stringify([out, [...ledger]]);
}

export async function count(table: string): Promise<number> {
  const [row] = await sql.unsafe(`select count(*)::int as n from "${table}"`);
  return Number(row?.n);
}

export async function written(): Promise<number> {
  let total = 0;
  for (const table of TABLES) total += await count(table);
  const [row] = await sql`select count(*)::int as n from settings where key = 'import_content'`;
  return total + Number(row?.n);
}

export async function working() {
  const connection = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: urlFor("owner_admin") });
  try {
    return await readWorking(connection);
  } finally {
    await connection.close();
  }
}

export async function seedProjects(...slugs: string[]): Promise<void> {
  for (const slug of slugs) await sql`insert into projects (slug, hidden) values (${slug}, false)`;
}

export function folder(files: Record<string, string | Uint8Array>): string {
  const root = mkdtempSync(join(tmpdir(), "import-db-"));
  roots.push(root);
  mkdirSync(join(root, "content"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, "content", path)), { recursive: true });
    writeFileSync(join(root, "content", path), body);
  }
  return join(root, "content");
}

/**
 * The fixtures laid out as the owner's own folder is.
 */
export function contentCopy(): string {
  const from = folder({});
  cpSync(join(FIXTURES, "essays"), join(from, "writing"), { recursive: true });
  cpSync(join(FIXTURES, "unfinished"), join(from, "unfinished"), { recursive: true });
  for (const name of ["about.md", "resume.yaml", "privacy.md"]) {
    cpSync(join(FIXTURES, name), join(from, name));
  }
  return from;
}

export const essay = (slug: string, extra = "", body = "Words.") =>
  `---\ntitle: T\nslug: ${slug}\nsummary: S\nstatus: published\ndate: 2026-01-02\n${extra}---\n\n${body}\n`;

export const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"' };

/**
 * The text a reader of the old page sees, without the footnote numbers and the footnote list.
 */
export async function oldText(markdown: string): Promise<string> {
  const { html } = await renderEssay(markdown);
  return collapse(
    html
      .replace(/<section data-footnotes[\s\S]*?<\/section>/g, "")
      .replace(/<sup>[\s\S]*?<\/sup>/g, "")
      .replace(/<\/(p|h[1-6]|li|ul|ol|pre|td|th|tr|blockquote)>|<br>/g, " ")
      .replace(/<[^>]*>/g, "")
      .replace(/&#x([0-9A-Fa-f]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
      .replace(/&(amp|lt|gt|quot);/g, (_, name) => ENTITIES[name] as string),
  );
}

export const newText = (doc: Doc) => collapse(plainText(doc));

export const bodyOf = (raw: string) => raw.replace(/^---\n[\s\S]*?\n---\n/, "");

/**
 * Gives the calling describe block its own migrated database, emptied before each test and
 * dropped at the end, with the temporary folders.
 */
export function useDatabase(): void {
  beforeAll(async () => {
    maintenance = superuser(adminUrl);
    await maintenance.sql.unsafe(`create database ${database}`);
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
        root: REPO,
        log: () => {},
      },
      "local",
      join(REPO, "packages/db/migrations"),
    );
    owner = superuser(urlFor());
    sql = owner.sql;
  }, 120_000);

  beforeEach(async () => {
    await sql.unsafe(
      "truncate articles, notes_unfinished, profile, resume_entries, pages, projects cascade",
    );
    await sql`delete from settings where key = 'import_content'`;
  });

  afterAll(async () => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
    await owner?.close();
    await maintenance?.sql.unsafe(`drop database if exists ${database} with (force)`);
    await closeAll();
  });
}
