import assert from "node:assert/strict";
import { RRF_K, SEMANTIC_MIN } from "../../search/src/rank";
import { isEligible, type PersonaFactState } from "./eligibility";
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
  generation: number;
};

export type FactView = {
  id: number;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  generation: number;
};

export type Evidence = {
  id: string;
  label: string;
  text: string;
  url: string;
  fact: { id: number; generation: number } | null;
};

const PAGE_BOOST = 0.02;

/**
 * Rebuilds a fact's state from the public facts view, which lists only facts that are public,
 * approved, unexpired and unrevoked right now, so those four fields are fixed here.
 */
export function factState(view: FactView): PersonaFactState {
  return {
    audience: "public",
    approvedAt: new Date(0),
    effectiveFrom: view.effectiveFrom,
    effectiveTo: view.effectiveTo,
    expiresAt: null,
    revokedAt: null,
    generation: view.generation,
  };
}

/** True when a fact passage is still eligible at the passage's own generation. */
export function factStillEligible(
  fact: { id: number; generation: number },
  facts: ReadonlyMap<number, FactView>,
  now: Date,
): boolean {
  const view = facts.get(fact.id);
  return view !== undefined && isEligible(factState(view), now, fact.generation);
}

/**
 * Picks the evidence for one question. A fact passage is dropped unless its fact is eligible at the
 * passage's generation; the caller's filter drops anything else that may not be shown. Survivors
 * are fused by reciprocal rank across the three methods and capped at six.
 */
export function selectEvidence(
  rows: readonly RetrievedRow[],
  facts: ReadonlyMap<number, FactView>,
  now: Date,
  allow: (row: RetrievedRow) => boolean,
  page: string | null,
): Evidence[] {
  const seen = new Map<number, { row: RetrievedRow; fused: number; methods: Set<string> }>();
  const position = { fulltext: 0, fuzzy: 0, semantic: 0 };
  for (const row of rows) {
    const rank = position[row.method]++;
    if (row.sourceType === "fact") {
      const id = Number(row.sourceId);
      if (
        !Number.isInteger(id) ||
        !factStillEligible({ id, generation: row.generation }, facts, now)
      )
        continue;
    }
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
  const evidence = ranked.map(({ row }, index): Evidence => {
    const isFact = row.sourceType === "fact";
    return {
      id: `s${index + 1}`,
      label: row.title,
      text: row.passage,
      url: row.url,
      fact: isFact ? { id: Number(row.sourceId), generation: row.generation } : null,
    };
  });
  assert.ok(evidence.length <= MAX_PASSAGES, "at most six passages reach the model");
  return evidence;
}
