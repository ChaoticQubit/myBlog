import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

function ignored(path: string): boolean {
  const result = Bun.spawnSync(["git", "check-ignore", "-q", "--no-index", path], { cwd: root });
  return result.exitCode === 0;
}

describe("agent files stay out of git", () => {
  test.each([".claude/settings.json", ".claude/agents/reviewer.md", ".mcp.json"])(
    "%s is ignored",
    (path) => {
      expect(ignored(path)).toBe(true);
    },
  );

  test(".claude/review-policy.json is not ignored", () => {
    expect(ignored(".claude/review-policy.json")).toBe(false);
  });
});
