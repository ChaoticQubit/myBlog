import assert from "node:assert/strict";

export type PersonaFactState = {
  audience: "private" | "public";
  approvedAt: Date | null;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  generation: number;
};

/**
 * The fifth law, REQ-PERSONA-1: a fact may support a public AI answer only when it is public,
 * approved at or before now, inside its effective window (from inclusive, to exclusive), not
 * expired, never revoked, and carried at the fact's current generation. Anything else is refused.
 */
export function isEligible(fact: PersonaFactState, now: Date, evidenceGeneration: number): boolean {
  assert(!Number.isNaN(now.getTime()), "eligibility needs a valid instant");
  assert(Number.isInteger(evidenceGeneration), "the evidence generation must be an integer");
  const at = now.getTime();
  if (fact.audience !== "public") return false;
  if (fact.approvedAt === null || fact.approvedAt.getTime() > at) return false;
  if (fact.effectiveFrom !== null && fact.effectiveFrom.getTime() > at) return false;
  if (fact.effectiveTo !== null && fact.effectiveTo.getTime() <= at) return false;
  if (fact.expiresAt !== null && fact.expiresAt.getTime() <= at) return false;
  if (fact.revokedAt !== null) return false;
  return fact.generation === evidenceGeneration;
}
