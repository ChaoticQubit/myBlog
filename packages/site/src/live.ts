import assert from "node:assert/strict";
import type { Problem } from "@myblog/blocks/parse";
import type { Connection } from "@myblog/db/client";
import type postgres from "postgres";
import { type Change, itemKey, type Live, titleOf } from "./diff";
import type { ItemKind, Snapshot } from "./kinds";
import { parseItem } from "./parse";

export type ReaderDb = Pick<Connection, "sql">;

export class UnreadableItem extends Error {
  constructor(
    readonly kind: ItemKind,
    readonly id: string,
    readonly title: string,
    readonly problems: readonly Problem[],
  ) {
    const reasons = problems.map(({ path, reason }) => `${path || "data"} ${reason}`).join("; ");
    super(`${kind} "${title}" (${id}) cannot be read: ${reasons}`);
  }
}

/** A stored item as a trusted value, or an UnreadableItem thrown with its name. */
export function toLive(kind: ItemKind, id: string, data: object, hash: string): Live {
  const parsed = parseItem(kind, data);
  if (!parsed.ok) throw new UnreadableItem(kind, id, titleOf(kind, id, data), parsed.problems);
  return { kind, id, data: parsed.data, hash } as Live;
}

export async function liveItems(sql: postgres.ISql): Promise<Live[]> {
  const rows = await sql<{ kind: ItemKind; id: string; data: object; hash: string }[]>`
    select kind, item_id as id, data, hash from public_items
    order by kind collate "C", item_id collate "C"`;
  return rows.map(({ kind, id, data, hash }) => toLive(kind, id, data, hash));
}

export const readLive = (db: ReaderDb): Promise<Live[]> => liveItems(db.sql);

/** What would be live once the picked changes are applied to what is live now. */
export function stateAfter(live: readonly Live[], picked: readonly Change[]): Snapshot[] {
  const next = new Map<string, Snapshot>(
    live.map(({ hash, ...item }) => [itemKey(item), item as Snapshot]),
  );
  const seen = new Set<string>();
  for (const change of picked) {
    const key = itemKey(change);
    assert.ok(!seen.has(key), `${key} is picked twice`);
    seen.add(key);
    assert.ok(change.before !== null || change.after !== null, `${key} changes nothing`);
    for (const side of [change.before, change.after]) {
      assert.ok(side === null || itemKey(side) === key, `${key} holds another item`);
    }
    if (change.after === null) next.delete(key);
    else next.set(key, change.after);
  }
  return [...next.values()];
}
