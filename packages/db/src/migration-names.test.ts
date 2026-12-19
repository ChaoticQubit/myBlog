import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

test("migration files are numbered 0000 upward with no gap", () => {
  const names = readdirSync(join(import.meta.dir, "../migrations"))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  expect(names.map((name) => name.slice(0, 4))).toEqual(
    names.map((_, index) => String(index).padStart(4, "0")),
  );
});
