import assert from "node:assert/strict";

export type ReindexInput = { commit: string; changed: string[] };
export type Reindex = (input: ReindexInput) => Promise<void>;

/**
 * Hook called by publish after the content commit is on the remote. The
 * indexer leaf replaces this body; until then it only checks its input.
 */
export const reindex: Reindex = async (input) => {
  assert.match(input.commit, /^[0-9a-f]{40}$/, "reindex needs a full commit id");
  assert.ok(input.changed.length > 0, "reindex needs at least one changed path");
};
