import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

const root = join(import.meta.dir, "../..");
const BLOCKS = /(from\s+|import\s*\(?\s*)["'](@myblog\/blocks|[./]*\/blocks\/src)/;

test("no browser code of this package imports the document package", () => {
  const files = [...new Glob("**/*.{ts,tsx}").scanSync(root)].filter(
    (file) => !/\.test\.tsx?$/.test(file),
  );
  expect(files).toContain("admin/editor/schema.ts");
  expect(files.filter((file) => BLOCKS.test(readFileSync(join(root, file), "utf8")))).toEqual([]);
});
