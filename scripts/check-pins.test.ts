import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPins } from "./check-pins";

function root(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "pins-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

describe("checkPins", () => {
  test("a repository with no essays has no failures", async () => {
    expect(await checkPins(root({}), true)).toEqual([]);
  });

  test("a published essay with unreadable front matter fails the check", async () => {
    const dir = root({ "content/writing/a.md": "no front matter here" });
    const failures = await checkPins(dir, true);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.essay).toBe("content/writing/a.md");
  });

  test("a published essay with no pins passes", async () => {
    const text = '---\ntitle: "T"\nslug: "t"\nsummary: "S"\nstatus: published\n---\n\nBody\n';
    expect(await checkPins(root({ "content/writing/t.md": text }), true)).toEqual([]);
  });

  test("fixtures are skipped in production", async () => {
    const dir = root({ "fixtures/essays/a.md": "broken" });
    expect(await checkPins(dir, true)).toEqual([]);
    expect(await checkPins(dir, false)).toHaveLength(1);
  });
});
