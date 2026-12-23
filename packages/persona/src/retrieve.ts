import assert from "node:assert/strict";
import { RRF_K, SEMANTIC_MIN } from "../../search/src/rank";
import { MAX_PASSAGES } from "./preview";

export type RetrievedRow = {
  passageId: number;
  sourceType: string;
  sourceId: string;
  url: string;
  title: string;
  passage: string;
  method: "fulltext" | "fuzzy" | "semantic";
  score: number;
  /** The released snapshot the passage was cut from. */
  hash: string;
};

export type Evidence = {
  id: string;
  label: string;
  text: string;
  url: string;
  hash: string;
};

const PAGE_BOOST = 0.02;
const SNAPSHOT_HASH = /^[0-9a-f]{64}$/;

/**
 * Picks the evidence for one question from released passages. The caller's filter drops what may
 * not be shown; survivors are fused by reciprocal rank across the three methods and capped at six.
 */
export function selectEvidence(
  rows: readonly RetrievedRow[],
  allow: (row: RetrievedRow) => boolean,
  page: string | null,
): Evidence[] {
  const seen = new Map<number, { row: RetrievedRow; fused: number; methods: Set<string> }>();
  const position = { fulltext: 0, fuzzy: 0, semantic: 0 };
  for (const row of rows) {
    assert.match(row.hash, SNAPSHOT_HASH, "every passage carries its snapshot hash");
    const rank = position[row.method]++;
    if (!allow(row)) continue;
    const entry = seen.get(row.passageId) ?? { row, fused: 0, methods: new Set<string>() };
    entry.fused += 1 / (RRF_K + rank + 1);
    entry.methods.add(row.method);
    seen.set(row.passageId, entry);
  }
  const ranked = [...seen.values()]
    .filter(
      (e) => !(e.methods.size === 1 && e.methods.has("semantic") && e.row.score < SEMANTIC_MIN),
    )
    .map((e) => ({
      row: e.row,
      score: e.fused + (page !== null && e.row.sourceId === page ? PAGE_BOOST : 0),
    }))
    .sort((a, b) => b.score - a.score || a.row.passageId - b.row.passageId)
    .slice(0, MAX_PASSAGES);
  const evidence = ranked.map(
    ({ row }, index): Evidence => ({
      id: `s${index + 1}`,
      label: row.title,
      text: row.passage,
      url: row.url,
      hash: row.hash,
    }),
  );
  assert.ok(evidence.length <= MAX_PASSAGES, "at most six passages reach the model");
  return evidence;
}
