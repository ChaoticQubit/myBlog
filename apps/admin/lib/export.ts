import { rm } from "node:fs/promises";
import { parseDoc } from "@myblog/blocks/parse";
import { toMarkdown } from "@myblog/blocks/to-markdown";
import type { Connection } from "@myblog/db/client";
import { createArchive } from "./archive.ts";

export const EXPORT_LIMIT_BYTES = 2 * 1024 ** 3;

const PLAIN = {
  profile: "id",
  contact_links: "id",
  resume_entries: "id",
  media_entries: "id",
  projects: "id",
  project_articles: "project_id, article_slug",
  repositories: "id",
  settings: "key",
  notes_unfinished: "slug",
  persona_versions: "id",
  persona_facts: "id",
  pages: "slug",
  media_assets: "id",
  media_variants: "asset_id, width",
} as const;

const OF_AN_ESSAY = {
  article_sources: "key",
  article_notes: "key",
  article_updates: "on_date, key",
} as const;

export const EXPORTED: readonly string[] = [
  ...Object.keys(PLAIN),
  ...Object.keys(OF_AN_ESSAY),
  "articles",
  "article_revisions",
  "blobs",
  "resume_pdfs",
];

export const LEFT_OUT: Readonly<Record<string, string>> = {
  snapshots: "published copies of the writing above",
  releases: "the record of each time something was made live",
  release_items: "the record of each time something was made live",
  live_items: "which published copy is live",
  search_passages: "rebuilt from the writing",
  snapshot_passages: "rebuilt from the writing",
  sync_batches: "the log of GitHub reads",
  audit_events: "the log of dashboard actions",
  chat_budget: "chat usage counters",
  schema_migrations: "the record of database changes",
};

const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

const README = `Everything written in the dashboard.

essays/     each essay as Markdown (.md) and as stored (.json), with its history
data/       everything else, one JSON file for each kind of thing
images/     stored pictures and files, named as data/media_variants.json names them
resume/     résumé PDFs, named as data/resume_pdfs.json numbers them

The .json files are the true copy. A very long essay exports to Markdown but cannot be
imported from it again. Passwords and keys are not included.
This is not a database backup: ${Object.keys(LEFT_OUT).join(", ")} are not in it.
`;

export class ExportTooLarge extends Error {
  constructor() {
    super("the export is larger than the limit");
  }
}

export type ExportOptions = {
  limitBytes?: number;
  now?: Date;
  onEntry?: (path: string) => Promise<void>;
};

type Row = Record<string, unknown> & { id: string };

function markdown(row: Row): string | null {
  const parsed = parseDoc(row.body);
  if (!parsed.ok) return null;
  const notes = (row.article_notes as { key: string; text: never }[]).map(
    (note) => [note.key, note.text ?? []] as const,
  );
  const front = ["title", "slug", "summary", "tags", "state", "published_on", "updated_on"]
    .map((key) => `${key}: ${JSON.stringify(row[key])}`)
    .join("\n");
  return `---\n${front}\n---\n\n${toMarkdown(parsed.doc, new Map(notes))}`;
}

/**
 * Writes everything the owner wrote into a new tar.gz, read from one snapshot of the database.
 * Throws ExportTooLarge past the limit, and leaves no file behind when it throws.
 */
export async function writeExport(
  connection: Connection,
  file: string,
  { limitBytes = EXPORT_LIMIT_BYTES, now = new Date(), onEntry }: ExportOptions = {},
): Promise<void> {
  const archive = createArchive(file, now);
  let total = 0;
  const add = async (path: string, content: string | Buffer) => {
    total += Buffer.byteLength(content);
    if (total > limitBytes) throw new ExportTooLarge();
    await archive.add(path, content);
    await onEntry?.(path);
  };
  const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

  try {
    await connection.sql.begin("isolation level repeatable read read only", async (sql) => {
      const rows = async (query: string, values: string[] = []) =>
        (await sql.unsafe<{ row: Row }[]>(query, values)).map((each) => each.row);
      const ids = async (table: string, order: string) =>
        (
          await sql.unsafe<{ id: string }[]>(
            `select id::text as id from public.${table} order by ${order}`,
          )
        ).map((each) => each.id);

      await add("README.txt", README);
      for (const [table, order] of Object.entries(PLAIN)) {
        await add(
          `data/${table}.json`,
          pretty(await rows(`select to_jsonb(t) as row from public.${table} t order by ${order}`)),
        );
      }
      for (const id of await ids("articles", "slug")) {
        const [essay] = await rows(
          "select to_jsonb(t) as row from public.articles t where id = $1",
          [id],
        );
        if (!essay) continue;
        for (const [table, order] of Object.entries(OF_AN_ESSAY)) {
          essay[table] = await rows(
            `select to_jsonb(t) as row from public.${table} t where article_id = $1
             order by ${order}`,
            [id],
          );
        }
        const slug = String(essay.slug);
        await add(`essays/${slug}.json`, pretty(essay));
        const text = markdown(essay);
        if (text !== null) await add(`essays/${slug}.md`, text);
        const revisions = await sql<{ id: string }[]>`
          select id::text as id from article_revisions where article_id = ${id} order by id`;
        for (const revision of revisions) {
          const [row] = await rows(
            "select to_jsonb(t) as row from public.article_revisions t where id = $1",
            [revision.id],
          );
          await add(`essays/${slug}/history-${revision.id}.json`, pretty(row));
        }
      }
      for (const { hash } of await sql<{ hash: string }[]>`select hash from blobs order by hash`) {
        const [blob] = await sql<{ mime: string; bytes: Buffer }[]>`
          select mime, bytes from blobs where hash = ${hash}`;
        if (blob) await add(`images/${hash}.${EXTENSIONS[blob.mime] ?? "bin"}`, blob.bytes);
      }
      const pdfs = await rows(
        "select to_jsonb(t) - 'content' as row from public.resume_pdfs t order by id",
      );
      await add("data/resume_pdfs.json", pretty(pdfs));
      for (const id of await ids("resume_pdfs", "id")) {
        const [pdf] = await sql<{ content: Buffer }[]>`
          select content from resume_pdfs where id = ${id}::bigint`;
        if (pdf) await add(`resume/${id}.pdf`, pdf.content);
      }
    });
    await archive.close();
  } catch (error) {
    archive.abort();
    await rm(file, { force: true });
    throw error;
  }
}
