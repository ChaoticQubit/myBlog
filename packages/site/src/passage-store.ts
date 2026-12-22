import assert from "node:assert/strict";
import type postgres from "postgres";
import {
  EMBED_BATCH,
  EMBED_MAX_CHARS,
  EMBED_VERSION,
  EmbedError,
  type EmbedOptions,
  embedAll,
} from "../../search/src/embed";
import type { ItemKind, Snapshot } from "./kinds";
import { parseItem } from "./parse";
import { passagesOf } from "./passages";

export type Stored = {
  readonly stored: number;
  readonly unreadable: readonly string[];
};

export type Embed = (texts: readonly string[], options: EmbedOptions) => Promise<number[][]>;

export type Embedded = {
  readonly reused: number;
  readonly embedded: number;
  readonly missing: number;
  readonly failure?: string;
};

/**
 * Writes the passages of stored snapshots, without vectors and without any network call, so it
 * may run inside a release transaction. Run it as `owner_admin`. Repeating it changes nothing.
 */
export async function storePassages(
  sql: postgres.ISql,
  hashes: readonly string[],
): Promise<Stored> {
  for (const hash of hashes) assert.match(hash, /^[0-9a-f]{64}$/, "a snapshot hash");
  const wanted = [...new Set(hashes)];
  if (wanted.length === 0) return { stored: 0, unreadable: [] };
  const rows = await sql<{ hash: string; kind: ItemKind; item_id: string; data: unknown }[]>`
    select hash, kind, item_id, data from snapshots where hash in ${sql(wanted)} order by hash`;
  assert.equal(rows.length, wanted.length, "every hash names a stored snapshot");
  let stored = 0;
  const unreadable: string[] = [];
  for (const { hash, kind, item_id, data } of rows) {
    const parsed = parseItem(kind, data);
    if (!parsed.ok) {
      unreadable.push(hash);
      continue;
    }
    const passages = passagesOf({ kind, id: item_id, data: parsed.data } as Snapshot).map(
      (passage) => ({
        hash,
        kind,
        item_id,
        anchor: passage.anchor,
        source_type: passage.sourceType,
        source_id: passage.sourceId,
        url: passage.url,
        title: passage.title,
        text: passage.text,
        published_on: passage.publishedOn,
        effective_from: passage.effectiveFrom,
        effective_to: passage.effectiveTo,
      }),
    );
    if (passages.length === 0) continue;
    const written = await sql`
      insert into snapshot_passages ${sql(passages)} on conflict (hash, anchor) do nothing`;
    stored += written.count;
  }
  return { stored, unreadable };
}

/**
 * Fills the vectors that are missing or from another model, copying those of identical text
 * first. An embedding failure is reported, not thrown, and text search works meanwhile. Run it
 * outside any transaction, as `owner_admin` or `indexer`.
 */
export async function embedPassages(
  sql: postgres.Sql,
  options: EmbedOptions & { readonly embed?: Embed },
): Promise<Embedded> {
  const embed = options.embed ?? embedAll;
  const reused = await sql`
    update snapshot_passages p
    set embedding = d.embedding, embedding_version = d.embedding_version
    from snapshot_passages d
    where (p.embedding is null or p.embedding_version is distinct from ${EMBED_VERSION})
      and d.embedding is not null and d.embedding_version = ${EMBED_VERSION}
      and d.title = p.title and d.text = p.text`;
  const todo = await sql<{ id: string; title: string; text: string }[]>`
    select id, title, text from snapshot_passages
    where embedding is null or embedding_version is distinct from ${EMBED_VERSION}
    order by id`;
  let done = 0;
  let failure: string | undefined;
  while (done < todo.length && failure === undefined) {
    const batch = todo.slice(done, done + EMBED_BATCH);
    try {
      const vectors = await embed(
        batch.map((row) => `${row.title}\n\n${row.text}`.slice(0, EMBED_MAX_CHARS)),
        options,
      );
      assert.equal(vectors.length, batch.length, "one vector per passage");
      for (const [index, row] of batch.entries()) {
        await sql`
          update snapshot_passages
          set embedding = ${`[${vectors[index]?.join(",")}]`}::extensions.vector,
            embedding_version = ${EMBED_VERSION}
          where id = ${row.id}`;
      }
      done += batch.length;
    } catch (error) {
      if (!(error instanceof EmbedError)) throw error;
      failure = error.message;
    }
  }
  return {
    reused: reused.count,
    embedded: done,
    missing: todo.length - done,
    ...(failure === undefined ? {} : { failure }),
  };
}
