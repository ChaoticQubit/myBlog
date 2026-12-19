import { describe, expect, test } from "bun:test";
import { assertNotHosted } from "./guard.ts";

describe("assertNotHosted", () => {
  test("passes locally", () => {
    expect(() => assertNotHosted({})).not.toThrow();
  });
  test("refuses when VERCEL is set", () => {
    expect(() => assertNotHosted({ VERCEL: "1" })).toThrow("Vercel");
  });
});
