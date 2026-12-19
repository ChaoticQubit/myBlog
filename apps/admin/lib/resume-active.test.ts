import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { activeIds, planActivation, type VersionRow } from "./resume-active.ts";

const rows = (n: number, active?: number): VersionRow[] =>
  Array.from({ length: n }, (_, i) => ({ id: i + 1, active: i + 1 === active }));

describe("planActivation", () => {
  test("activates the target when nothing is active", () => {
    expect(activeIds(planActivation(rows(3), 2))).toEqual([2]);
  });
  test("moves the active flag and never leaves two rows active", () => {
    expect(activeIds(planActivation(rows(3, 1), 3))).toEqual([3]);
  });
  test("rolling back is the same move to an earlier row", () => {
    const forward = planActivation(rows(3, 1), 3);
    expect(activeIds(planActivation(forward, 1))).toEqual([1]);
  });
  test("activating the active row changes nothing", () => {
    expect(activeIds(planActivation(rows(3, 2), 2))).toEqual([2]);
  });
  test("an absent target leaves the rows as they were", () => {
    expect(planActivation(rows(3, 2), 9)).toEqual(rows(3, 2));
    expect(planActivation([], 1)).toEqual([]);
  });
  test("the input is not mutated", () => {
    const input = rows(3, 1);
    planActivation(input, 2);
    expect(input).toEqual(rows(3, 1));
  });
  test("refuses an input with two active rows", () => {
    const bad = rows(3).map((r) => ({ ...r, active: r.id !== 3 }));
    expect(() => planActivation(bad, 1)).toThrow("more than one active");
  });
  test("refuses duplicate ids", () => {
    expect(() =>
      planActivation(
        [
          { id: 1, active: false },
          { id: 1, active: false },
        ],
        1,
      ),
    ).toThrow("duplicate");
  });
  test("any sequence of activations keeps at most one row active", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 8 }),
        fc.array(fc.integer({ min: 0, max: 10 })),
        (n, targets) => {
          let state = rows(n);
          for (const target of targets) {
            state = planActivation(state, target);
            expect(activeIds(state).length).toBeLessThanOrEqual(1);
          }
        },
      ),
    );
  });
});
