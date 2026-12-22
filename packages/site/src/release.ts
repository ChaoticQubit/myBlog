import assert from "node:assert/strict";
import type postgres from "postgres";
import { blobsOf, type Change, type ItemProblem, itemKey, titleOf } from "./diff";
import type { ItemKind, Snapshot } from "./kinds";
import { liveItems, stateAfter } from "./live";
import { parseItem } from "./parse";
import { storePassages } from "./passage-store";
import { validateRelease } from "./validate";
import type { OwnerDb } from "./working";

export type ReleaseId = string;

export type Released =
  | { readonly ok: true; readonly id: ReleaseId; readonly state: "applied" | "scheduled" }
  | { readonly ok: false; readonly reason: "empty" }
  | { readonly ok: false; readonly reason: "invalid"; readonly problems: ItemProblem[] }
  | {
      readonly ok: false;
      readonly reason: "stale";
      readonly items: Pick<Change, "kind" | "id" | "title">[];
    };

export type RolledBack =
  | { readonly ok: true; readonly id: ReleaseId }
  | { readonly ok: false; readonly reason: "not_applied" | "unchanged" }
  | { readonly ok: false; readonly reason: "unreadable"; readonly problems: ItemProblem[] };

export type ReleaseSummary = {
  readonly id: ReleaseId;
  readonly state: "scheduled" | "applied" | "cancelled" | "failed";
  readonly runAt: string;
  readonly appliedAt: string | null;
  readonly failure: string | null;
  readonly changes: Pick<Change, "kind" | "id" | "title" | "change">[];
};

export const MAX_LISTED = 100;

const READ_COMMITTED = "isolation level read committed";
const UTC = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const ID = /^[1-9][0-9]{0,17}$/;

type ItemChange = {
  readonly kind: ItemKind;
  readonly id: string;
  readonly before: string | null;
  readonly after: string | null;
};

/** The row of a statement that always gives exactly one. */
export function single<T>(rows: readonly T[]): T {
  const [row] = rows;
  assert.ok(row !== undefined && rows.length === 1, "expected exactly one row");
  return row;
}

const lockReleases = (sql: postgres.ISql) =>
  sql`select pg_advisory_xact_lock(hashtextextended('public.apply_release', 0))`;

async function record(sql: postgres.ISql, items: ItemChange[], at: Date | null) {
  const created = single(
    await sql<{ id: ReleaseId }[]>`
      insert into releases (run_at)
      values (coalesce(${at?.toISOString() ?? null}::text::timestamptz, now()))
      returning id`,
  );
  for (const { kind, id, before, after } of items) {
    await sql`insert into release_items (release_id, kind, item_id, before_hash, after_hash)
      values (${created.id}, ${kind}, ${id}, ${before}, ${after})`;
  }
  await storePassages(
    sql,
    items.flatMap(({ after }) => (after === null ? [] : [after])),
  );
  if (at === null) await sql`select apply_release(${created.id})`;
  return created.id;
}

type Parsed =
  | { readonly ok: true; readonly item: Snapshot }
  | { readonly ok: false; readonly problems: ItemProblem[] };

function reparse(kind: ItemKind, id: string, data: object): Parsed {
  const parsed = parseItem(kind, data);
  if (parsed.ok) return { ok: true, item: { kind, id, data: parsed.data } as Snapshot };
  const title = titleOf(kind, id, data);
  const problems = parsed.problems.map(({ path, reason }) => ({ kind, id, title, path, reason }));
  return { ok: false, problems };
}

/** The picks holding what the parser returns, so nothing else a caller sent can be stored. */
function reparsePicked(picked: readonly Change[]) {
  const problems: ItemProblem[] = [];
  const changes = picked.map((change): Change => {
    if (change.after === null) return change;
    const { kind, id, data } = change.after;
    const result = reparse(kind, id, data);
    if (result.ok) return { ...change, after: result.item };
    problems.push(...result.problems);
    return change;
  });
  return { changes, problems };
}

/** A résumé PDF is uploaded to its own table; only one that passed the upload check may move on. */
async function missingBlobs(sql: postgres.ISql, items: Snapshot[]): Promise<ItemProblem[]> {
  const problems: ItemProblem[] = [];
  for (const item of items) {
    for (const hash of blobsOf(item)) {
      const [found] = await sql`
        select 1 from blobs where hash = ${hash}
        union all
        select 1 from resume_pdfs
        where ${item.kind === "resume_pdf"} and sha256 = ${hash}
          and sanitized and approved_at <= now()
        limit 1`;
      if (found !== undefined) continue;
      const { kind, id, data } = item;
      const reason = "its file is gone or did not pass the upload check. Upload it again.";
      problems.push({ kind, id, title: titleOf(kind, id, data), path: "blob", reason });
    }
  }
  return problems;
}

async function store(sql: postgres.ISql, item: Snapshot): Promise<string> {
  const blobs = blobsOf(item);
  if (item.kind === "resume_pdf") {
    await sql`insert into blobs (hash, mime, bytes)
      select sha256, 'application/pdf', content from resume_pdfs
      where sha256 = ${item.data.blob} and sanitized and approved_at <= now()
      limit 1
      on conflict (hash) do nothing`;
  }
  const rows = await sql<{ hash: string }[]>`
    select snapshot_put(${item.kind}, ${item.id}, ${JSON.stringify(item.data)}::text::jsonb,
      ${`{${blobs.join(",")}}`}::text::text[]) as hash`;
  return single(rows).hash;
}

/**
 * Publishes the picked changes, all or nothing. Without `at` they go live at once; with it they
 * wait. Releases take turns, so each one is judged against what is live when it is written.
 */
export async function release(
  db: OwnerDb,
  picked: readonly Change[],
  at: Date | null,
): Promise<Released> {
  if (picked.length === 0) return { ok: false, reason: "empty" };
  return db.sql.begin(READ_COMMITTED, async (sql): Promise<Released> => {
    await lockReleases(sql);
    const live = await liveItems(sql);
    const hashes = new Map(live.map((item) => [itemKey(item), item.hash]));
    const stale = picked.filter(
      (change) => (hashes.get(itemKey(change)) ?? null) !== (change.before?.hash ?? null),
    );
    if (stale.length > 0) {
      const items = stale.map(({ kind, id, title }) => ({ kind, id, title }));
      return { ok: false, reason: "stale", items };
    }
    const { changes, problems: unparsed } = reparsePicked(picked);
    if (unparsed.length > 0) return { ok: false, reason: "invalid", problems: unparsed };
    const after = changes.flatMap((change) => (change.after === null ? [] : [change.after]));
    const problems = [
      ...validateRelease(stateAfter(live, changes), live),
      ...(await missingBlobs(sql, after)),
    ];
    if (problems.length > 0) return { ok: false, reason: "invalid", problems };
    const items: ItemChange[] = [];
    for (const change of changes) {
      const { kind, id } = change;
      const before = change.before?.hash ?? null;
      const next = change.after === null ? null : await store(sql, change.after);
      if (next !== before) items.push({ kind, id, before, after: next });
    }
    if (items.length === 0) return { ok: false, reason: "empty" };
    const id = await record(sql, items, at);
    return { ok: true, id, state: at === null ? "applied" : "scheduled" };
  }) as Promise<Released>;
}

/**
 * Makes live what it was right after release `to`, as a new release. History is replayed in the
 * order releases went live.
 */
export async function rollback(db: OwnerDb, to: ReleaseId): Promise<RolledBack> {
  if (!ID.test(to)) return { ok: false, reason: "not_applied" };
  return db.sql.begin(READ_COMMITTED, async (sql): Promise<RolledBack> => {
    await lockReleases(sql);
    const [target] = await sql<{ order: string }[]>`
      select applied_order as order from releases where id = ${to} and state = 'applied'`;
    if (target === undefined) return { ok: false, reason: "not_applied" };
    const rows = await sql<(ItemChange & { data: object | null })[]>`
      with then_live as (
        select distinct on (i.kind, i.item_id) i.kind, i.item_id, i.after_hash as hash
        from release_items i
        join releases r on r.id = i.release_id
        where r.applied_order <= ${target.order}
        order by i.kind, i.item_id, r.applied_order desc
      ), moved as (
        select kind, item_id, l.hash as before, t.hash as after
        from live_items l
        full join then_live t using (kind, item_id)
        where l.hash is distinct from t.hash
      )
      select m.kind, m.item_id as id, m.before, m.after, s.data
      from moved m
      left join snapshots s on s.hash = m.after
      order by m.kind, m.item_id`;
    if (rows.length === 0) return { ok: false, reason: "unchanged" };
    const problems = rows.flatMap(({ kind, id, data }) => {
      const result = data === null ? null : reparse(kind, id, data);
      return result === null || result.ok ? [] : result.problems;
    });
    if (problems.length > 0) return { ok: false, reason: "unreadable", problems };
    return { ok: true, id: await record(sql, [...rows], null) };
  }) as Promise<RolledBack>;
}

type ReleaseRow = Omit<ReleaseSummary, "changes">;
type ChangeRow = {
  readonly release: ReleaseId;
  readonly kind: ItemKind;
  readonly id: string;
  readonly before: string | null;
  readonly after: string | null;
  readonly data: object;
};

function summaryOf({
  kind,
  id,
  before,
  after,
  data,
}: ChangeRow): ReleaseSummary["changes"][number] {
  const change = before === null ? "new" : after === null ? "removed" : "edited";
  return { kind, id, title: titleOf(kind, id, data), change };
}

/**
 * The newest releases first: applied ones in the order they went live, a waiting or refused one
 * by the time it was made.
 */
export async function listReleases(db: OwnerDb, limit: number): Promise<ReleaseSummary[]> {
  assert.ok(
    Number.isInteger(limit) && limit >= 1 && limit <= MAX_LISTED,
    `the limit must be a whole number from 1 to ${MAX_LISTED}`,
  );
  return db.sql.begin("isolation level repeatable read read only", async (sql) => {
    const releases = await sql<ReleaseRow[]>`
      with shown as (
        select *, case when applied_order is null then created_at
          else max(applied_at) over (order by applied_order nulls last) end as shown_at
        from releases
      )
      select id, state, failure,
        to_char(run_at at time zone 'utc', ${UTC}) as "runAt",
        to_char(applied_at at time zone 'utc', ${UTC}) as "appliedAt"
      from shown
      order by shown_at desc, applied_order desc nulls last, id desc
      limit ${limit}`;
    if (releases.length === 0) return [];
    const changes = await sql<ChangeRow[]>`
      select i.release_id as release, i.kind, i.item_id as id,
        i.before_hash as before, i.after_hash as after,
        case when a.data ->> 'state' = 'withdrawn' and b.hash is not null then b.data
          else coalesce(a.data, b.data) end - 'body' - 'description' - 'variants' as data
      from release_items i
      left join snapshots a on a.hash = i.after_hash
      left join snapshots b on b.hash = i.before_hash
      where i.release_id in ${sql(releases.map((row) => row.id))}
      order by i.kind, i.item_id`;
    return releases.map((row) => ({
      ...row,
      changes: changes.filter((change) => change.release === row.id).map(summaryOf),
    }));
  }) as Promise<ReleaseSummary[]>;
}
