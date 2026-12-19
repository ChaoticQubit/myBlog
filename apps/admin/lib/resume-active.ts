import assert from "node:assert/strict";

export type VersionRow = { readonly id: number; readonly active: boolean };

/** The ids of the rows flagged active, in row order. */
export function activeIds(rows: readonly VersionRow[]): number[] {
  return rows.filter((row) => row.active).map((row) => row.id);
}

/**
 * The flags after activating one version, which is also how a rollback works.
 * A target that is not among the rows leaves the rows as they were. The input must
 * already hold at most one active row and no repeated id, as the database guarantees.
 */
export function planActivation(rows: readonly VersionRow[], targetId: number): VersionRow[] {
  assert(activeIds(rows).length <= 1, "more than one active résumé row");
  assert(new Set(rows.map((row) => row.id)).size === rows.length, "duplicate résumé row id");
  const present = rows.some((row) => row.id === targetId);
  const next = rows.map((row) => ({
    id: row.id,
    active: present ? row.id === targetId : row.active,
  }));
  assert(activeIds(next).length <= 1, "activation left more than one active résumé row");
  return next;
}
