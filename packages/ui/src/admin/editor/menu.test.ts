import { expect, test } from "bun:test";
import { BLOCK_ITEMS, matching } from "./menu";

const names = (query: string) => matching(query).map((item) => item.label);

test("lists every block the owner can add when nothing is typed", () => {
  expect(names("")).toEqual(BLOCK_ITEMS.map((item) => item.label));
  expect(names("").length).toBe(17);
});

test("filters by the start of any word of a name or its other names", () => {
  expect(names("head")).toEqual(["Heading", "Smaller heading", "Smallest heading"]);
  expect(names("Box")).toEqual(["Note box", "Tip box", "Warning box"]);
  expect(names("check")).toEqual(["Task list"]);
  expect(names("h3")).toEqual(["Smaller heading"]);
  expect(names("you")).toEqual(["Video"]);
  expect(names("warning b")).toEqual(["Warning box"]);
  expect(names("zzz")).toEqual([]);
});
