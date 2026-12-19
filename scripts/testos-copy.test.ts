import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const SKIPPED_FOLDERS = ["node_modules", ".venv", "target", ".testy", ".git"];

/**
 * Returns the tracked paths that have a folder segment testOS leaves out of its run copy.
 * The list mirrors SKIP_DIRS at src/run.rs:66 of testOS commit 08db839; the last segment is a
 * file name and is never skipped.
 */
export function pathsInSkippedFolders(paths: string[], skipped: string[]): string[] {
  return paths.filter((p) =>
    p
      .split("/")
      .slice(0, -1)
      .some((seg) => skipped.includes(seg)),
  );
}

describe("testOS run copy", () => {
  test("flags a path under a skipped folder at any depth and ignores a skipped name used as a file", () => {
    const paths = [
      "apps/admin/app/target/route.ts",
      "target/x.rs",
      "a/node_modules/b/c.js",
      "a/target",
      "apps/admin/app/connection/route.ts",
    ];
    expect(pathsInSkippedFolders(paths, SKIPPED_FOLDERS)).toEqual([
      "apps/admin/app/target/route.ts",
      "target/x.rs",
      "a/node_modules/b/c.js",
    ]);
  });

  test("no tracked path has a folder segment that testOS skips when it copies the app", () => {
    const root = join(import.meta.dir, "..");
    const out = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: root });
    expect(out.exitCode).toBe(0);
    const tracked = out.stdout.toString().split("\0").filter(Boolean);
    expect(tracked.length).toBeGreaterThan(0);
    expect(pathsInSkippedFolders(tracked, SKIPPED_FOLDERS)).toEqual([]);
  });
});
