import { describe, expect, test } from "bun:test";
import { buildEngraving } from "./engraving";

describe("buildEngraving", () => {
  test("returns identical data on every call", () => {
    expect(buildEngraving()).toEqual(buildEngraving());
  });

  test("draws a sky, four ridges and birds", () => {
    const drawing = buildEngraving();
    expect(drawing.sky).toHaveLength(55);
    expect(drawing.ridges).toHaveLength(4);
    expect(drawing.birds.startsWith("M")).toBe(true);
  });

  test("keeps every number finite", () => {
    const drawing = buildEngraving();
    const all = [
      ...drawing.sky,
      drawing.birds,
      ...drawing.ridges.flatMap((r) => [r.outline, r.hatch]),
    ];
    for (const path of all) {
      expect(path).not.toMatch(/NaN|Infinity/);
    }
  });
});
