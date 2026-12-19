import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PublishError, publish } from "./publish";
import { reindex } from "./reindex";

const ESSAY =
  '---\ntitle: "T"\nslug: "t"\nsummary: "S"\nstatus: published\ndate: 2026-01-01\n---\n\nBody\n';

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}

function put(root: string, name: string, text: string): void {
  mkdirSync(join(root, name, ".."), { recursive: true });
  writeFileSync(join(root, name), text);
}

function setup(): { work: string; bare: string } {
  const base = mkdtempSync(join(tmpdir(), "publish-"));
  const bare = join(base, "remote.git");
  const work = join(base, "work");
  git(base, "init", "--bare", "-b", "prod", bare);
  git(base, "clone", bare, work);
  git(work, "config", "user.name", "Test");
  git(work, "config", "user.email", "test@example.invalid");
  git(work, "checkout", "-b", "prod");
  put(work, "README.md", "site\n");
  put(work, "content/writing/seed.md", ESSAY.replace('slug: "t"', 'slug: "seed"'));
  git(work, "add", "-A");
  git(work, "commit", "-m", "chore: seed");
  git(work, "push", "origin", "prod");
  git(work, "checkout", "-b", "dev");
  git(work, "push", "origin", "dev");
  return { work, bare };
}

function cloneOther(work: string, bare: string): string {
  const other = join(work, "..", "other");
  git(work, "clone", bare, other);
  git(other, "config", "user.name", "Test");
  git(other, "config", "user.email", "test@example.invalid");
  git(other, "checkout", "prod");
  return other;
}

const quiet = { log: () => {} };

describe("publish", () => {
  test("pushes a content-only commit to prod and fast-forwards dev", async () => {
    const { work, bare } = setup();
    put(work, "content/writing/t.md", ESSAY);
    const calls: string[][] = [];
    const result = await publish({
      root: work,
      ...quiet,
      reindex: async (input) => {
        calls.push(input.changed);
      },
    });
    expect(result.status).toBe("published");
    const remote = git(bare, "rev-parse", "prod");
    expect(remote).toBe(result.commit ?? "");
    expect(git(work, "rev-parse", "dev")).toBe(remote);
    expect(git(work, "status", "--porcelain")).toBe("");
    expect(git(bare, "show", "--name-only", "--format=", "prod")).toBe("content/writing/t.md");
    expect(readFileSync(join(work, "content/writing/t.md"), "utf8")).toBe(ESSAY);
    expect(calls).toEqual([["content/writing/t.md"]]);
  });

  test("nothing to publish leaves the remote alone", async () => {
    const { work, bare } = setup();
    const before = git(bare, "rev-parse", "prod");
    const result = await publish({ root: work, ...quiet });
    expect(result.status).toBe("nothing");
    expect(git(bare, "rev-parse", "prod")).toBe(before);
  });

  test("a dirty file outside content is refused", async () => {
    const { work, bare } = setup();
    const before = git(bare, "rev-parse", "prod");
    put(work, "content/writing/t.md", ESSAY);
    put(work, "README.md", "changed\n");
    await expect(publish({ root: work, ...quiet })).rejects.toThrow(PublishError);
    await expect(publish({ root: work, ...quiet })).rejects.toThrow("README.md");
    expect(git(bare, "rev-parse", "prod")).toBe(before);
  });

  test("an untracked file outside content is refused", async () => {
    const { work } = setup();
    put(work, "content/writing/t.md", ESSAY);
    put(work, "notes.txt", "x\n");
    await expect(publish({ root: work, ...quiet })).rejects.toThrow("notes.txt");
  });

  test("a branch other than dev is refused", async () => {
    const { work, bare } = setup();
    const before = git(bare, "rev-parse", "prod");
    git(work, "checkout", "-b", "feat/x");
    put(work, "content/writing/t.md", ESSAY);
    await expect(publish({ root: work, ...quiet })).rejects.toThrow("branch");
    expect(git(bare, "rev-parse", "prod")).toBe(before);
  });

  test("a broken pin or unreadable essay is refused before any commit", async () => {
    const { work, bare } = setup();
    const before = git(bare, "rev-parse", "prod");
    const head = git(work, "rev-parse", "HEAD");
    put(work, "content/writing/bad.md", "no front matter here");
    await expect(publish({ root: work, ...quiet })).rejects.toThrow("check-pins");
    expect(git(bare, "rev-parse", "prod")).toBe(before);
    expect(git(work, "rev-parse", "HEAD")).toBe(head);
  });

  test("a prod that moved before the run is built on top of", async () => {
    const { work, bare } = setup();
    const other = cloneOther(work, bare);
    put(other, "content/writing/x.md", ESSAY.replace('slug: "t"', 'slug: "x"'));
    git(other, "add", "-A");
    git(other, "commit", "-m", "chore: other");
    git(other, "push", "origin", "prod");
    const moved = git(bare, "rev-parse", "prod");
    put(work, "content/writing/t.md", ESSAY);
    const result = await publish({ root: work, ...quiet });
    expect(result.status).toBe("published");
    expect(git(bare, "rev-parse", "prod^")).toBe(moved);
    expect(git(bare, "diff", moved, "prod", "--name-only")).toContain("content/writing/t.md");
  });

  test("a prod that moves during the push is refused without force and changes nothing", async () => {
    const { work, bare } = setup();
    const other = cloneOther(work, bare);
    put(other, "content/writing/x.md", ESSAY.replace('slug: "t"', 'slug: "x"'));
    git(other, "add", "-A");
    git(other, "commit", "-m", "chore: other");
    const hook = join(work, ".git/hooks/pre-push");
    writeFileSync(
      hook,
      `#!/bin/sh\nunset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE\ncd "${other}" && git push -q origin prod\n`,
    );
    chmodSync(hook, 0o755);
    const head = git(work, "rev-parse", "HEAD");
    put(work, "content/writing/t.md", ESSAY);
    await expect(publish({ root: work, ...quiet })).rejects.toThrow("rejected");
    expect(git(bare, "rev-parse", "prod")).toBe(git(other, "rev-parse", "HEAD"));
    expect(git(bare, "ls-tree", "-r", "--name-only", "prod", "content")).not.toContain("t.md");
    expect(git(work, "rev-parse", "HEAD")).toBe(head);
    expect(git(work, "status", "--porcelain")).toBe("?? content/writing/t.md");
  });

  test("dev ahead of prod publishes content only and never promotes code", async () => {
    const { work, bare } = setup();
    const oldProd = git(bare, "rev-parse", "prod");
    put(work, "README.md", "code\n");
    put(work, "src/feature.ts", "export const x = 1;\n");
    git(work, "add", "-A");
    git(work, "commit", "-m", "feat: unpromoted code");
    put(work, "content/writing/t.md", ESSAY);
    const result = await publish({ root: work, ...quiet });
    expect(result.status).toBe("published");
    expect(result.sync).toBe("merge");
    const newProd = git(bare, "rev-parse", "prod");
    expect(git(bare, "diff", oldProd, newProd, "--name-only")).toBe("content/writing/t.md");
    expect(git(bare, "show", `${newProd}:README.md`)).toBe("site");
    expect(git(bare, "ls-tree", "-r", "--name-only", newProd)).not.toContain("src/feature.ts");
  });

  test("dev ahead of prod gets a merge commit that keeps its own code", async () => {
    const { work, bare } = setup();
    put(work, "README.md", "code\n");
    git(work, "commit", "-am", "feat: unpromoted code");
    const codeCommit = git(work, "rev-parse", "HEAD");
    put(work, "content/writing/t.md", ESSAY);
    const calls: string[][] = [];
    const result = await publish({
      root: work,
      ...quiet,
      reindex: async (input) => {
        calls.push(input.changed);
      },
    });
    const prod = git(bare, "rev-parse", "prod");
    expect(git(work, "log", "-1", "--format=%s", "dev")).toBe(
      "chore(content): sync published essays from prod",
    );
    expect(git(work, "rev-parse", "dev^1")).toBe(codeCommit);
    expect(git(work, "rev-parse", "dev^2")).toBe(prod);
    expect(git(work, "merge-base", "--is-ancestor", prod, "dev")).toBe("");
    expect(readFileSync(join(work, "README.md"), "utf8")).toBe("code\n");
    expect(readFileSync(join(work, "content/writing/t.md"), "utf8")).toBe(ESSAY);
    expect(git(work, "status", "--porcelain")).toBe("");
    expect(git(bare, "rev-parse", "dev")).not.toBe(git(work, "rev-parse", "dev"));
    expect(calls).toEqual([["content/writing/t.md"]]);
    expect(result.commit).toBe(prod);
  });

  test("a merge-back conflict aborts cleanly and says prod holds the essay", async () => {
    const { work, bare } = setup();
    put(work, "content/writing/seed.md", ESSAY.replace('slug: "t"', 'slug: "seed"') + "dev edit\n");
    git(work, "commit", "-am", "docs: edit seed on dev");
    const devHead = git(work, "rev-parse", "HEAD");
    put(
      work,
      "content/writing/seed.md",
      ESSAY.replace('slug: "t"', 'slug: "seed"') + "published edit\n",
    );
    const error = await publish({ root: work, ...quiet }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PublishError);
    expect((error as Error).message).toContain("prod already holds");
    expect(git(bare, "show", "prod:content/writing/seed.md")).toContain("published edit");
    expect(git(work, "rev-parse", "HEAD")).toBe(devHead);
    expect(git(work, "status", "--porcelain")).toBe("");
    expect(
      Bun.spawnSync(["git", "rev-parse", "-q", "--verify", "MERGE_HEAD"], { cwd: work }).exitCode,
    ).toBe(1);
  });

  test("an essay whose pin cannot be verified is refused before any push", async () => {
    const { work, bare } = setup();
    const before = git(bare, "rev-parse", "prod");
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("{}", { status: 404 }),
    });
    try {
      const pinned = ESSAY.replace(
        "date: 2026-01-01\n",
        `date: 2026-01-01\nsession:\n  sources:\n    - id: p1\n      primary: true\n      repository: example/repo\n      commit: "${"a".repeat(40)}"\n      path: src/lib.rs\n      lines: [1, 2]\n      label: "L"\n`,
      );
      put(work, "content/writing/t.md", pinned);
      const error = await publish({
        root: work,
        ...quiet,
        pinClient: { baseUrl: `http://127.0.0.1:${server.port}` },
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PublishError);
      expect((error as Error).message).toContain("check-pins");
      expect((error as Error).message).toContain("pin p1");
    } finally {
      server.stop(true);
    }
    expect(git(bare, "rev-parse", "prod")).toBe(before);
  });

  test("dry run prints the plan and changes nothing", async () => {
    const { work, bare } = setup();
    const before = git(bare, "rev-parse", "prod");
    const head = git(work, "rev-parse", "HEAD");
    put(work, "content/writing/t.md", ESSAY);
    const lines: string[] = [];
    let hooked = false;
    const result = await publish({
      root: work,
      dryRun: true,
      log: (line) => lines.push(line),
      reindex: async () => {
        hooked = true;
      },
    });
    expect(result.status).toBe("dry-run");
    expect(lines.join("\n")).toContain("content/writing/t.md");
    expect(git(bare, "rev-parse", "prod")).toBe(before);
    expect(git(work, "rev-parse", "HEAD")).toBe(head);
    expect(git(work, "status", "--porcelain")).toBe("?? content/writing/t.md");
    expect(hooked).toBe(false);
  });
});

describe("reindex", () => {
  test("is a no-op for valid input", async () => {
    await reindex({ commit: "a".repeat(40), changed: ["content/writing/t.md"] });
  });

  test("rejects a malformed commit id and an empty change list", async () => {
    await expect(reindex({ commit: "abc", changed: ["x"] })).rejects.toThrow();
    await expect(reindex({ commit: "a".repeat(40), changed: [] })).rejects.toThrow();
  });
});

describe("build gate", () => {
  test("check-pins exits non-zero on broken production content", () => {
    const dir = mkdtempSync(join(tmpdir(), "gate-"));
    put(dir, "content/writing/bad.md", "no front matter here");
    const result = Bun.spawnSync(["bun", join(import.meta.dir, "check-pins.ts"), dir], {
      env: { ...process.env, VERCEL_ENV: "production" },
    });
    expect(result.exitCode).toBe(1);
  });

  test("the web build runs check-pins before next build", () => {
    const manifest = JSON.parse(
      readFileSync(join(import.meta.dir, "../apps/web/package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    const build = manifest.scripts.build ?? "";
    expect(build.indexOf("check-pins")).toBeGreaterThanOrEqual(0);
    expect(build.indexOf("check-pins")).toBeLessThan(build.indexOf("next build"));
  });
});
