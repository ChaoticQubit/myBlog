import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { numberProjects, referenceNumber } from "./numbering";

describe("numberProjects", () => {
  test("an empty list numbers nothing", () => {
    expect(numberProjects([]).size).toBe(0);
  });

  test("one project is number 1", () => {
    expect([...numberProjects(["a"])]).toEqual([["a", 1]]);
  });

  test("three projects are 1 to 3 in owner order", () => {
    expect([...numberProjects(["c", "a", "b"])]).toEqual([
      ["c", 1],
      ["a", 2],
      ["b", 3],
    ]);
  });

  test("five projects number only the first three", () => {
    const numbers = numberProjects(["a", "b", "c", "d", "e"]);
    expect(numbers.size).toBe(3);
    expect(numbers.get("d")).toBeUndefined();
    expect(numbers.get("e")).toBeUndefined();
  });

  test("an essay linked to a fourth project gets no number", () => {
    const numbers = numberProjects(["a", "b", "c", "d"]);
    expect(referenceNumber(numbers, "d")).toBeUndefined();
    expect(referenceNumber(numbers, "b")).toBe(2);
    expect(referenceNumber(numbers, undefined)).toBeUndefined();
    expect(referenceNumber(numbers, "missing")).toBeUndefined();
  });

  test("duplicate slugs are rejected", () => {
    expect(() => numberProjects(["a", "a"])).toThrow();
  });

  test("property: numbers are exactly 1..min(3, n) in order", () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.string({ minLength: 1 }), { maxLength: 12 }), (slugs) => {
        const numbers = numberProjects(slugs);
        const count = Math.min(3, slugs.length);
        expect(numbers.size).toBe(count);
        slugs.forEach((slug, index) => {
          expect(referenceNumber(numbers, slug)).toBe(index < count ? index + 1 : undefined);
        });
      }),
    );
  });
});
