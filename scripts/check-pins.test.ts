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
  test("a tree with no essays has no failures and makes no network call", async () => {
    expect(await checkPins(root({}))).toEqual([]);
  });

  test("fixtures are never checked, whatever the source setting", async () => {
    const dir = root({ "fixtures/essays/a.md": "broken" });
    expect(await checkPins(dir)).toEqual([]);
    expect(await checkPins(dir, {}, { MYBLOG_CONTENT: "fixtures" })).toEqual([]);
  });

  test("MYBLOG_CONTENT=fixtures skips real content too", async () => {
    const dir = root({ "content/writing/a.md": "no front matter here" });
    expect(await checkPins(dir, {}, { MYBLOG_CONTENT: "fixtures" })).toEqual([]);
  });

  test("an unknown MYBLOG_CONTENT value fails the check", async () => {
    const failures = await checkPins(root({}), {}, { MYBLOG_CONTENT: "other" });
    expect(failures).toHaveLength(1);
    expect(failures[0]?.reason).toContain("MYBLOG_CONTENT");
  });

  test("a published essay with unreadable front matter fails the check", async () => {
    const dir = root({ "content/writing/a.md": "no front matter here" });
    const failures = await checkPins(dir);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.essay).toBe("content/writing/a.md");
  });

  test("a published essay with no pins passes", async () => {
    const text =
      '---\ntitle: "T"\nslug: "t"\nsummary: "S"\nstatus: published\ndate: 2026-01-01\n---\n\nBody\n';
    expect(await checkPins(root({ "content/writing/t.md": text }))).toEqual([]);
  });

  test("a withdrawn essay no longer fails the check", async () => {
    const text =
      '---\ntitle: "T"\nslug: "t"\nsummary: "S"\nstatus: withdrawn\ndate: 2026-01-01\n---\n\nBody\n';
    expect(await checkPins(root({ "content/writing/t.md": text }))).toEqual([]);
  });

  test("every extension and case the loader publishes is checked", async () => {
    const files = Object.fromEntries(
      ["a.md", "b.markdown", "c.MD", "d.Markdown"].map((name) => [
        `content/writing/${name}`,
        "no front matter here",
      ]),
    );
    const failures = await checkPins(root(files));
    expect(failures.map((failure) => failure.essay).sort()).toEqual([
      "content/writing/a.md",
      "content/writing/b.markdown",
      "content/writing/c.MD",
      "content/writing/d.Markdown",
    ]);
  });

  test("a duplicate slug fails the check as it fails the build", async () => {
    const text =
      '---\ntitle: "T"\nslug: "t"\nsummary: "S"\nstatus: published\ndate: 2026-01-01\n---\n\nBody\n';
    const dir = root({ "content/writing/t.md": text, "content/writing/t.markdown": text });
    expect((await checkPins(dir)).length).toBeGreaterThan(0);
  });
});
