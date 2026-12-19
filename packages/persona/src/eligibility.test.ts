import { describe, expect, test } from "bun:test";
import { isEligible, type PersonaFactState } from "./eligibility";

const NOW = new Date("2026-06-15T12:00:00Z");
const at = (iso: string) => new Date(iso);

function fact(over: Partial<PersonaFactState> = {}): PersonaFactState {
  return {
    audience: "public",
    approvedAt: at("2026-06-01T00:00:00Z"),
    effectiveFrom: null,
    effectiveTo: null,
    expiresAt: null,
    revokedAt: null,
    generation: 3,
    ...over,
  };
}

describe("isEligible", () => {
  test("an approved, public, current fact is usable", () => {
    expect(isEligible(fact(), NOW, 3)).toBe(true);
  });
  test("a private fact is refused even when approved", () => {
    expect(isEligible(fact({ audience: "private" }), NOW, 3)).toBe(false);
  });
  test("an unapproved fact is refused", () => {
    expect(isEligible(fact({ approvedAt: null }), NOW, 3)).toBe(false);
  });
  test("approval counts from its own instant", () => {
    expect(isEligible(fact({ approvedAt: NOW }), NOW, 3)).toBe(true);
    expect(isEligible(fact({ approvedAt: at("2026-06-15T12:00:01Z") }), NOW, 3)).toBe(false);
  });
  test("the effective window is from inclusive and to exclusive", () => {
    expect(isEligible(fact({ effectiveFrom: NOW }), NOW, 3)).toBe(true);
    expect(isEligible(fact({ effectiveFrom: at("2026-06-15T12:00:01Z") }), NOW, 3)).toBe(false);
    expect(isEligible(fact({ effectiveTo: at("2026-06-15T12:00:01Z") }), NOW, 3)).toBe(true);
    expect(isEligible(fact({ effectiveTo: NOW }), NOW, 3)).toBe(false);
  });
  test("an expired fact is refused at the expiry instant", () => {
    expect(isEligible(fact({ expiresAt: at("2026-06-15T12:00:01Z") }), NOW, 3)).toBe(true);
    expect(isEligible(fact({ expiresAt: NOW }), NOW, 3)).toBe(false);
  });
  test("a revoked fact is refused whatever the time", () => {
    expect(isEligible(fact({ revokedAt: at("2030-01-01T00:00:00Z") }), NOW, 3)).toBe(false);
    expect(isEligible(fact({ revokedAt: at("2026-06-10T00:00:00Z") }), NOW, 3)).toBe(false);
  });
  test("evidence from another generation is refused", () => {
    expect(isEligible(fact(), NOW, 2)).toBe(false);
    expect(isEligible(fact(), NOW, 4)).toBe(false);
  });
  test("an invalid instant trips the assertion", () => {
    expect(() => isEligible(fact(), new Date("nope"), 3)).toThrow("valid instant");
  });
  test("a non-integer generation trips the assertion", () => {
    expect(() => isEligible(fact(), NOW, 1.5)).toThrow("integer");
  });
});
