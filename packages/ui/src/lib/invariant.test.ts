import { expect, test } from "bun:test";
import { invariant } from "./invariant";

test("passes on a truthy condition", () => {
  expect(() => invariant(1, "never thrown")).not.toThrow();
});

test("throws an Error carrying the message on a falsy condition", () => {
  expect(() => invariant(0, "boom")).toThrow(new Error("boom"));
  expect(() => invariant(null, "gone")).toThrow("gone");
});
