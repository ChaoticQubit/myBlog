import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertOnlyContent,
  PublishError,
  parseArgs,
  parseChanges,
  parseMergeTree,
  publish,
} from "./publish";
import { reindex } from "./reindex";

process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_SYSTEM = "/dev/null";
process.env.GIT_TERMINAL_PROMPT = "0";

const essay = (slug: string, tail = "", status = "published"): string =>
  `---\ntitle: "T"\nslug: "${slug}"\nsummary: "S"\nstatus: ${status}\ndate: 2026-01-01\n---\n\nBody\n${tail}`;
const ESSAY = essay("t");
const T = "content/writing/t.md";

function sh(cwd: string, cmd: string[]): { code: number; out: string; err: string } {
  const result = Bun.spawnSync(cmd, { cwd, env: process.env });
  return {
    code: result.exitCode,
    out: result.stdout.toString().trim(),
    err: result.stderr.toString().trim(),
  };
}

function git(cwd: string, ...args: string[]): string {
  const result = sh(cwd, ["git", ...args]);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.err}`);
  return result.out;
}

function put(root: string, name: string, text: string): void {
  mkdirSync(join(root, name, ".."), { recursive: true });
  writeFileSync(join(root, name), text);
}

function read(root: string, name: string): string | null {
  return existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8") : null;
}

function configure(dir: string): void {
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
}

function setup(seedContent = true): { work: string; bare: string } {
  const base = mkdtempSync(join(tmpdir(), "publish-"));
  const bare = join(base, "remote.git");
  const work = join(base, "work");
  git(base, "init", "-q", "--bare", "-b", "prod", bare);
  git(base, "clone", "-q", bare, work);
  configure(work);
  git(work, "checkout", "-q", "-b", "prod");
  put(work, "README.md", "site\n");
  put(work, ".gitignore", "drafts/\nout/\n");
  if (seedContent) put(work, "content/writing/seed.md", essay("seed"));
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "chore: seed");
  git(work, "push", "-q", "origin", "prod");
  git(work, "checkout", "-q", "-b", "dev");
  git(work, "push", "-q", "origin", "dev");
  return { work, bare };
}

function cloneOther(work: string, bare: string): string {
  const other = join(work, "..", "other");
  git(work, "clone", "-q", bare, other);
  configure(other);
  git(other, "checkout", "-q", "prod");
  return other;
}

function pushToProd(other: string, message: string): void {
  git(other, "add", "-A");
  git(other, "commit", "-q", "-m", message);
  git(other, "push", "-q", "origin", "prod");
}

function commitAll(cwd: string, message: string): void {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", message);
}

async function conflictScenario(prior = false): Promise<{ work: string; bare: string }> {
  const { work, bare } = setup();
  if (prior) {
    put(work, T, ESSAY);
    await publish({ root: work, ...quiet });
  }
  const other = cloneOther(work, bare);
  put(other, "content/writing/seed.md", essay("seed").replace('title: "T"', 'title: "Prod title"'));
  pushToProd(other, "docs(content): retitle on prod");
  put(work, "content/writing/seed.md", essay("seed").replace('title: "T"', 'title: "Dev title"'));
  commitAll(work, "docs: retitle on dev");
  return { work, bare };
}

const prodFiles = (bare: string): string[] =>
  git(bare, "ls-tree", "-r", "--name-only", "prod", "content").split("\n").filter(Boolean);
const prodText = (bare: string, path: string): string => git(bare, "show", `prod:${path}`);
const lastLine = (text: string | null): string | null =>
  text === null ? null : (text.trimEnd().split("\n").pop() ?? "");
const quiet = { log: () => {} };
const status = (work: string): string => git(work, "status", "--porcelain");

describe("publish", () => {
  test("commits content on dev and puts a content-only commit on prod", async () => {
    const { work, bare } = setup();
    const oldProd = git(bare, "rev-parse", "prod");
    const oldHead = git(work, "rev-parse", "HEAD");
    put(work, T, ESSAY);
    const calls: string[][] = [];
    const result = await publish({
      root: work,
      ...quiet,
      reindex: async (input) => {
        calls.push(input.changed);
      },
    });
    expect(result.status).toBe("published");
    const newProd = git(bare, "rev-parse", "prod");
    expect(newProd).toBe(result.commit ?? "");
    expect(git(bare, "rev-parse", "prod^")).toBe(oldProd);
    expect(git(bare, "diff", "--name-status", oldProd, newProd)).toBe(`A\t${T}`);
    expect(git(bare, "log", "-1", "--format=%s", "prod")).toBe("chore(content): publish essays");
    expect(git(work, "rev-parse", "HEAD^")).toBe(oldHead);
    expect(git(work, "log", "-1", "--format=%s")).toBe("chore(content): publish essays");
    expect(git(work, "ls-tree", "-r", "--name-only", "HEAD", "content")).toContain(T);
    expect(status(work)).toBe("");
    expect(read(work, T)).toBe(ESSAY);
    expect(calls).toEqual([[T]]);
  });

  test("pushes dev to the remote after prod", async () => {
    const { work, bare } = setup();
    put(work, T, ESSAY);
    await publish({ root: work, ...quiet });
    expect(git(bare, "rev-parse", "dev")).toBe(git(work, "rev-parse", "HEAD"));
  });

  test("a remote dev that moved ahead reports the dev failure with prod already pushed", async () => {
    const { work, bare } = setup();
    const other = cloneOther(work, bare);
    git(other, "checkout", "-q", "dev");
    put(other, "NOTES.md", "ahead\n");
    commitAll(other, "docs: ahead on remote dev");
    git(other, "push", "-q", "origin", "dev");
    const remoteDev = git(bare, "rev-parse", "dev");
    put(work, T, ESSAY);
    const lines: string[] = [];
    let reindexed = false;
    const error = await publish({
      root: work,
      log: (line) => lines.push(line),
      reindex: async () => {
        reindexed = true;
      },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PublishError);
    expect((error as Error).message).toContain("prod is live");
    expect((error as Error).message).toContain("git push origin dev");
    expect(git(bare, "ls-tree", "-r", "--name-only", "prod", "content")).toContain(T);
    expect(git(bare, "rev-parse", "dev")).toBe(remoteDev);
    expect(reindexed).toBe(false);
  });

  test("a dry run pushes neither prod nor dev", async () => {
    const { work, bare } = setup();
    const prod = git(bare, "rev-parse", "prod");
    const dev = git(bare, "rev-parse", "dev");
    put(work, T, ESSAY);
    await publish({ root: work, dryRun: true, ...quiet });
    expect(git(bare, "rev-parse", "prod")).toBe(prod);
    expect(git(bare, "rev-parse", "dev")).toBe(dev);
  });

  test("nothing to publish leaves the remote and dev alone", async () => {
    const { work, bare } = setup();
    const before = git(bare, "rev-parse", "prod");
    const head = git(work, "rev-parse", "HEAD");
    const result = await publish({ root: work, ...quiet });
    expect(result.status).toBe("nothing");
    expect(git(bare, "rev-parse", "prod")).toBe(before);
    expect(git(work, "rev-parse", "HEAD")).toBe(head);
  });

  test("a dirty, untracked or staged file outside content is refused", async () => {
    const { work, bare } = setup();
    const before = git(bare, "rev-parse", "prod");
    put(work, T, ESSAY);
    put(work, "README.md", "changed\n");
    await expect(publish({ root: work, ...quiet })).rejects.toThrow("README.md");
    git(work, "checkout", "--", "README.md");
    put(work, "notes.txt", "x\n");
    await expect(publish({ root: work, ...quiet })).rejects.toThrow("notes.txt");
    git(work, "add", "notes.txt");
    await expect(publish({ root: work, ...quiet })).rejects.toThrow("notes.txt");
    expect(git(bare, "rev-parse", "prod")).toBe(before);
  });

  test("a branch other than dev is refused", async () => {
    const { work, bare } = setup();
    const before = git(bare, "rev-parse", "prod");
    git(work, "checkout", "-q", "-b", "feat/x");
    put(work, T, ESSAY);
    await expect(publish({ root: work, ...quiet })).rejects.toThrow("branch");
    expect(git(bare, "rev-parse", "prod")).toBe(before);
  });

  test("a merge in progress is refused and left alone", async () => {
    const { work, bare } = setup();
    const before = git(bare, "rev-parse", "prod");
    git(work, "checkout", "-q", "-b", "docs/essay");
    put(work, "content/writing/seed.md", essay("seed", "branch line\n"));
    git(work, "commit", "-q", "-am", "docs: branch edit");
    git(work, "checkout", "-q", "dev");
    put(work, "content/writing/seed.md", essay("seed", "dev line\n"));
    git(work, "commit", "-q", "-am", "docs: dev edit");
    expect(sh(work, ["git", "merge", "docs/essay"]).code).toBe(1);
    const error = await publish({ root: work, ...quiet }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PublishError);
    expect((error as Error).message).toContain("merge");
    expect(git(bare, "rev-parse", "prod")).toBe(before);
    expect(sh(work, ["git", "rev-parse", "-q", "--verify", "MERGE_HEAD"]).code).toBe(0);
    expect(read(work, "content/writing/seed.md")).toContain("<<<<<<<");
  });

  test("a cherry-pick, revert or rebase in progress is refused", async () => {
    const { work, bare } = setup();
    const before = git(bare, "rev-parse", "prod");
    put(work, T, ESSAY);
    const head = git(work, "rev-parse", "HEAD");
    for (const marker of ["CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
      const path = join(work, ".git", marker);
      writeFileSync(path, `${head}\n`);
      const error = await publish({ root: work, ...quiet }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PublishError);
      unlinkSync(path);
    }
    mkdirSync(join(work, ".git", "rebase-merge"));
    await expect(publish({ root: work, ...quiet })).rejects.toThrow("rebase");
    expect(git(bare, "rev-parse", "prod")).toBe(before);
    expect(git(work, "rev-parse", "HEAD")).toBe(head);
  });

  test("a broken pin or unreadable essay is refused before any commit", async () => {
    const { work, bare } = setup();
    const before = git(bare, "rev-parse", "prod");
    const head = git(work, "rev-parse", "HEAD");
    put(work, "content/writing/bad.md", "no front matter here");
    await expect(publish({ root: work, ...quiet })).rejects.toThrow("check-pins");
    expect(git(bare, "rev-parse", "prod")).toBe(before);
    expect(git(work, "rev-parse", "HEAD")).toBe(head);
    expect(status(work)).toBe("?? content/writing/bad.md");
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
      put(work, T, pinned);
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

  test("a remote with no prod branch is a clear error that changes nothing", async () => {
    const base = mkdtempSync(join(tmpdir(), "publish-"));
    const bare = join(base, "remote.git");
    const work = join(base, "work");
    git(base, "init", "-q", "--bare", "-b", "dev", bare);
    git(base, "clone", "-q", bare, work);
    configure(work);
    git(work, "checkout", "-q", "-b", "dev");
    put(work, "README.md", "site\n");
    commitAll(work, "chore: seed");
    git(work, "push", "-q", "origin", "dev");
    put(work, T, ESSAY);
    const head = git(work, "rev-parse", "HEAD");
    const error = await publish({ root: work, ...quiet }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PublishError);
    expect((error as Error).message).toContain("prod");
    expect(git(work, "rev-parse", "HEAD")).toBe(head);
    expect(status(work)).toBe("?? content/");
  });

  test("an essay that exists only on prod survives, and prod-side edits are kept", async () => {
    const { work, bare } = setup();
    const other = cloneOther(work, bare);
    put(other, "content/writing/x.md", essay("x"));
    put(other, "content/writing/seed.md", essay("seed", "typo fixed on prod\n"));
    pushToProd(other, "docs(content): straight to prod");
    const moved = git(bare, "rev-parse", "prod");
    put(work, T, ESSAY);
    const result = await publish({ root: work, ...quiet });
    expect(result.status).toBe("published");
    expect(result.files).toEqual([T]);
    expect(git(bare, "rev-parse", "prod^")).toBe(moved);
    expect(git(bare, "diff", "--name-status", moved, "prod")).toBe(`A\t${T}`);
    expect(prodFiles(bare)).toContain("content/writing/x.md");
    expect(lastLine(prodText(bare, "content/writing/seed.md"))).toBe("typo fixed on prod");
  });

  test("a stale dev with no local change publishes nothing and deletes nothing on prod", async () => {
    const { work, bare } = setup();
    const other = cloneOther(work, bare);
    put(other, "content/writing/x.md", essay("x"));
    pushToProd(other, "docs(content): straight to prod");
    const moved = git(bare, "rev-parse", "prod");
    const result = await publish({ root: work, ...quiet });
    expect(result.status).toBe("nothing");
    expect(git(bare, "rev-parse", "prod")).toBe(moved);
  });

  test("a second publish sends only the new essay and a third says nothing", async () => {
    const { work, bare } = setup();
    put(work, T, ESSAY);
    await publish({ root: work, ...quiet });
    put(work, "content/writing/u.md", essay("u"));
    const second = await publish({ root: work, ...quiet });
    expect(second.files).toEqual(["content/writing/u.md"]);
    expect(prodFiles(bare)).toEqual(["content/writing/seed.md", T, "content/writing/u.md"]);
    const third = await publish({ root: work, ...quiet });
    expect(third.status).toBe("nothing");
  });

  test("an edit, a line removal and a deletion of a published essay are each sent alone", async () => {
    const { work, bare } = setup();
    put(work, T, essay("t", "line one\nline two\n"));
    await publish({ root: work, ...quiet });
    put(work, T, essay("t", "line one\nline two\nline three\n"));
    expect((await publish({ root: work, ...quiet })).files).toEqual([T]);
    expect(lastLine(prodText(bare, T))).toBe("line three");
    put(work, T, essay("t", "line two\nline three\n"));
    expect((await publish({ root: work, ...quiet })).files).toEqual([T]);
    expect(prodText(bare, T)).not.toContain("line one");
    unlinkSync(join(work, T));
    expect((await publish({ root: work, ...quiet })).files).toEqual([T]);
    expect(prodFiles(bare)).toEqual(["content/writing/seed.md"]);
    expect((await publish({ root: work, ...quiet })).status).toBe("nothing");
  });

  test("the same conflict clears after the merge even when an earlier publish exists", async () => {
    const { work, bare } = await conflictScenario(true);
    await expect(publish({ root: work, ...quiet })).rejects.toThrow("merge origin/prod");
    git(work, "fetch", "-q", "origin");
    expect(sh(work, ["git", "merge", "--no-edit", "origin/prod"]).code).toBe(1);
    put(work, "content/writing/seed.md", essay("seed").replace('title: "T"', 'title: "Both"'));
    commitAll(work, "chore: resolve");
    const result = await publish({ root: work, ...quiet });
    expect(result.files).toEqual(["content/writing/seed.md"]);
    expect(prodText(bare, "content/writing/seed.md")).toContain('title: "Both"');
    expect(prodFiles(bare)).toContain(T);
  });

  test("an edit on dev and a prod-only edit of the same line stop with a merge hint, then work after the merge", async () => {
    const { work, bare } = await conflictScenario();
    const before = git(bare, "rev-parse", "prod");
    const head = git(work, "rev-parse", "HEAD");
    const error = await publish({ root: work, ...quiet }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PublishError);
    expect((error as Error).message).toContain("content/writing/seed.md");
    expect((error as Error).message).toContain("merge origin/prod");
    expect(git(bare, "rev-parse", "prod")).toBe(before);
    expect(git(work, "rev-parse", "HEAD")).toBe(head);
    expect(status(work)).toBe("");
    git(work, "fetch", "-q", "origin");
    expect(sh(work, ["git", "merge", "--no-edit", "origin/prod"]).code).toBe(1);
    put(work, "content/writing/seed.md", essay("seed").replace('title: "T"', 'title: "Both"'));
    commitAll(work, "chore: resolve");
    const result = await publish({ root: work, ...quiet });
    expect(result.files).toEqual(["content/writing/seed.md"]);
    expect(prodText(bare, "content/writing/seed.md")).toContain('title: "Both"');
  });

  test("the first publish works when no dev commit tracks content", async () => {
    const { work, bare } = setup(false);
    const head = git(work, "rev-parse", "HEAD");
    put(work, T, ESSAY);
    const calls: string[][] = [];
    const reindexHook = async (input: { changed: string[] }) => {
      calls.push(input.changed);
    };
    const result = await publish({ root: work, ...quiet, reindex: reindexHook });
    expect(result.status).toBe("published");
    expect(prodFiles(bare)).toEqual([T]);
    expect(git(work, "rev-parse", "HEAD^")).toBe(head);
    expect(status(work)).toBe("");
    expect(calls).toEqual([[T]]);
    expect((await publish({ root: work, ...quiet, reindex: reindexHook })).status).toBe("nothing");
    expect(calls).toHaveLength(1);
  });

  test("a committed dev edit plus an uncommitted edit publishes the working tree once", async () => {
    const { work, bare } = setup();
    put(work, "content/writing/seed.md", essay("seed", "dev edit\n"));
    git(work, "commit", "-q", "-am", "docs: edit seed on dev");
    put(work, "content/writing/seed.md", essay("seed", "published edit\n"));
    const result = await publish({ root: work, ...quiet });
    expect(result.status).toBe("published");
    expect(lastLine(prodText(bare, "content/writing/seed.md"))).toBe("published edit");
    expect(lastLine(read(work, "content/writing/seed.md"))).toBe("published edit");
    expect((await publish({ root: work, ...quiet })).status).toBe("nothing");
    expect(lastLine(prodText(bare, "content/writing/seed.md"))).toBe("published edit");
  });

  test("an uncommitted delete and revert are kept and never reach prod", async () => {
    const { work, bare } = setup();
    put(work, "content/writing/x.md", essay("x"));
    put(work, "content/writing/seed.md", essay("seed", "dev edit\n"));
    commitAll(work, "docs: draft x and edit seed on dev");
    unlinkSync(join(work, "content/writing/x.md"));
    put(work, "content/writing/seed.md", essay("seed"));
    put(work, T, ESSAY);
    const result = await publish({ root: work, ...quiet });
    expect(result.files).toEqual([T]);
    expect(prodFiles(bare)).toEqual(["content/writing/seed.md", T]);
    expect(existsSync(join(work, "content/writing/x.md"))).toBe(false);
    expect(lastLine(read(work, "content/writing/seed.md"))).toBe("Body");
    expect(status(work)).toBe("");
    expect((await publish({ root: work, ...quiet })).status).toBe("nothing");
    expect(prodFiles(bare)).toEqual(["content/writing/seed.md", T]);
  });

  test("deleting the only essay on dev deletes it on prod and leaves dev with no content", async () => {
    const { work, bare } = setup();
    const before = git(bare, "rev-parse", "prod");
    unlinkSync(join(work, "content/writing/seed.md"));
    const result = await publish({ root: work, ...quiet });
    expect(result.status).toBe("published");
    expect(git(bare, "diff", "--name-status", before, "prod")).toBe("D\tcontent/writing/seed.md");
    expect(status(work)).toBe("");
    expect(git(work, "ls-tree", "-r", "--name-only", "HEAD", "content")).toBe("");
  });

  test("a reindex failure after the push is reported and the retry says nothing", async () => {
    const { work, bare } = setup();
    put(work, T, ESSAY);
    const error = await publish({
      root: work,
      ...quiet,
      reindex: async () => {
        throw new Error("indexer down");
      },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PublishError);
    expect((error as Error).message).toContain("reindex");
    expect((error as Error).message).toContain("indexer down");
    expect((error as Error).message).toContain("published");
    expect(prodFiles(bare)).toContain(T);
    expect((await publish({ root: work, ...quiet })).status).toBe("nothing");
  });

  test("a non-ASCII file name under content is published with its real name", async () => {
    const { work, bare } = setup();
    const name = "content/writing/img/Screenshot 10.30.45\u202fAM caf\u00e9.png";
    put(work, T, ESSAY);
    put(work, name, "png");
    const dry = await publish({ root: work, dryRun: true, ...quiet });
    expect(dry.files).toContain(name);
    const result = await publish({ root: work, ...quiet });
    expect(result.files).toContain(name);
    expect(
      git(bare, "-c", "core.quotePath=false", "ls-tree", "-r", "--name-only", "prod"),
    ).toContain(name);
  });

  test("an edit saved during the push stays in the working tree", async () => {
    const { work, bare } = setup();
    put(work, T, ESSAY);
    const hook = join(work, ".git/hooks/pre-push");
    writeFileSync(
      hook,
      `#!/bin/sh\nprintf 'late edit\\n' >> "${work}/${T}"\nprintf 'new note\\n' > "${work}/content/writing/note.txt"\nprintf 'late seed\\n' >> "${work}/content/writing/seed.md"\n`,
    );
    chmodSync(hook, 0o755);
    const result = await publish({ root: work, ...quiet });
    expect(result.status).toBe("published");
    expect(read(work, T)).toContain("late edit");
    expect(read(work, "content/writing/note.txt")).toBe("new note\n");
    expect(read(work, "content/writing/seed.md")).toContain("late seed");
    expect(prodText(bare, T)).not.toContain("late edit");
    expect(status(work)).toContain(` M ${T}`);
    expect(status(work)).toContain("?? content/writing/note.txt");
  });

  test("a staged new essay and a staged then edited essay both publish and leave a clean tree", async () => {
    const { work, bare } = setup();
    put(work, "README.md", "code\n");
    git(work, "commit", "-q", "-am", "feat: unpromoted code");
    put(work, T, ESSAY);
    git(work, "add", T);
    expect((await publish({ root: work, ...quiet })).status).toBe("published");
    expect(status(work)).toBe("");
    put(work, "content/writing/u.md", essay("u"));
    git(work, "add", "content/writing/u.md");
    put(work, "content/writing/u.md", essay("u", "unstaged tail\n"));
    expect((await publish({ root: work, ...quiet })).status).toBe("published");
    expect(lastLine(prodText(bare, "content/writing/u.md"))).toBe("unstaged tail");
    expect(status(work)).toBe("");
  });

  test("dev code is never promoted even with look-alike paths", async () => {
    const { work, bare } = setup();
    const oldProd = git(bare, "rev-parse", "prod");
    put(work, "README.md", "code\n");
    put(work, "src/feature.ts", "export const x = 1;\n");
    put(work, "content-extra/x.ts", "export const y = 1;\n");
    put(work, "apps/content/y.ts", "export const z = 1;\n");
    put(work, "contentx.ts", "export const w = 1;\n");
    commitAll(work, "feat: unpromoted code");
    put(work, T, ESSAY);
    const result = await publish({ root: work, ...quiet });
    expect(result.status).toBe("published");
    expect(git(bare, "diff", "--name-status", oldProd, "prod")).toBe(`A\t${T}`);
    expect(prodText(bare, "README.md")).toBe("site");
    expect(read(work, "src/feature.ts")).not.toBeNull();
    expect(git(work, "log", "-2", "--format=%s")).toContain("feat: unpromoted code");
  });

  test("a code conflict between dev and prod does not block or undo a content publish", async () => {
    const { work, bare } = setup();
    const other = cloneOther(work, bare);
    put(other, "README.md", "hotfix on prod\n");
    pushToProd(other, "fix: hotfix on prod");
    put(work, "README.md", "dev change\n");
    git(work, "commit", "-q", "-am", "feat: dev change");
    put(work, T, ESSAY);
    const result = await publish({ root: work, ...quiet });
    expect(result.status).toBe("published");
    expect(prodText(bare, "README.md")).toBe("hotfix on prod");
    expect(prodFiles(bare)).toContain(T);
    expect((await publish({ root: work, ...quiet })).status).toBe("nothing");
    expect(prodFiles(bare)).toContain(T);
  });

  test("ignored drafts stay in the working tree and off prod", async () => {
    const { work, bare } = setup();
    put(work, "content/drafts/wip.md", "private draft\n");
    put(work, "content/writing/out/wip2.md", "private draft 2\n");
    put(work, T, ESSAY);
    await publish({ root: work, ...quiet });
    expect(prodFiles(bare)).toEqual(["content/writing/seed.md", T]);
    expect(read(work, "content/drafts/wip.md")).toBe("private draft\n");
    expect(read(work, "content/writing/out/wip2.md")).toBe("private draft 2\n");
  });

  test("a concurrent fetch that rewrites FETCH_HEAD cannot change the base", async () => {
    const { work, bare } = setup();
    put(work, "README.md", "code\n");
    put(work, "src/feature.ts", "export const x = 1;\n");
    commitAll(work, "feat: unpromoted code");
    git(work, "push", "-q", "origin", "dev");
    const loop = Bun.spawn(["sh", "-c", "while :; do git fetch -q origin dev 2>/dev/null; done"], {
      cwd: work,
      env: process.env,
    });
    try {
      for (let index = 0; index < 8; index++) {
        const before = git(bare, "rev-parse", "prod");
        const name = `content/writing/e${index}.md`;
        put(work, name, essay(`e${index}`));
        const result = await publish({ root: work, ...quiet });
        expect(result.status).toBe("published");
        expect(git(bare, "diff", "--name-only", before, "prod")).toBe(name);
        expect(git(bare, "rev-parse", "prod^")).toBe(before);
      }
    } finally {
      loop.kill();
      await loop.exited;
    }
    expect(prodText(bare, "README.md")).toBe("site");
  });

  test("a prod that moves during the push is refused without force, and a retry succeeds", async () => {
    const { work, bare } = setup();
    const other = cloneOther(work, bare);
    put(other, "content/writing/x.md", essay("x"));
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", "chore: other");
    const hook = join(work, ".git/hooks/pre-push");
    writeFileSync(
      hook,
      `#!/bin/sh\nunset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE\ncd "${other}" && git push -q origin prod\n`,
    );
    chmodSync(hook, 0o755);
    put(work, T, ESSAY);
    await expect(publish({ root: work, ...quiet })).rejects.toThrow("rejected");
    const moved = git(other, "rev-parse", "HEAD");
    expect(git(bare, "rev-parse", "prod")).toBe(moved);
    expect(git(bare, "ls-tree", "-r", "--name-only", "prod", "content")).not.toContain("t.md");
    expect(status(work)).toBe("");
    unlinkSync(hook);
    const result = await publish({ root: work, ...quiet });
    expect(result.status).toBe("published");
    expect(git(bare, "rev-parse", "prod^")).toBe(moved);
    expect(prodFiles(bare)).toContain("content/writing/x.md");
    expect(prodFiles(bare)).toContain(T);
  });

  test("a hint to merge origin/prod is logged only when prod holds content dev lacks", async () => {
    const { work, bare } = setup();
    put(work, T, ESSAY);
    const plain: string[] = [];
    await publish({ root: work, log: (line) => plain.push(line) });
    expect(plain.filter((line) => line.includes("merge origin/prod"))).toHaveLength(0);
    const other = cloneOther(work, bare);
    put(other, "content/writing/x.md", essay("x"));
    pushToProd(other, "docs(content): straight to prod");
    put(work, "content/writing/u.md", essay("u"));
    const lines: string[] = [];
    await publish({ root: work, log: (line) => lines.push(line) });
    expect(lines.filter((line) => line.includes("merge origin/prod"))).toHaveLength(1);
  });
});

describe("publish dry run", () => {
  test("lists the exact files and changes no ref but refs/publish/prod", async () => {
    const { work, bare } = setup();
    const other = cloneOther(work, bare);
    put(other, "content/writing/x.md", essay("x"));
    pushToProd(other, "docs(content): straight to prod");
    const before = git(bare, "rev-parse", "prod");
    const head = git(work, "rev-parse", "HEAD");
    put(work, T, ESSAY);
    const refsBefore = git(work, "for-each-ref", "--format=%(refname) %(objectname)")
      .split("\n")
      .filter((line) => !line.startsWith("refs/publish/prod "))
      .join("\n");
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
    expect(result.files).toEqual([T]);
    expect(lines.join("\n")).toContain(T);
    expect(git(bare, "rev-parse", "prod")).toBe(before);
    expect(git(work, "rev-parse", "HEAD")).toBe(head);
    expect(status(work)).toBe(`?? ${T}`);
    expect(hooked).toBe(false);
    const refsAfter = git(work, "for-each-ref", "--format=%(refname) %(objectname)")
      .split("\n")
      .filter((line) => !line.startsWith("refs/publish/prod "))
      .join("\n");
    expect(refsAfter).toBe(refsBefore);
    expect(git(work, "rev-parse", "refs/publish/prod")).toBe(before);
  });

  test("sees an essay that is committed on dev but not on prod", async () => {
    const { work } = setup();
    put(work, T, ESSAY);
    commitAll(work, "docs: essay t on dev");
    const dry = await publish({ root: work, dryRun: true, ...quiet });
    expect(dry.status).toBe("dry-run");
    expect(dry.files).toEqual([T]);
    const real = await publish({ root: work, ...quiet });
    expect(real.files).toEqual(dry.files);
  });

  test("says nothing to publish when prod already has everything", async () => {
    const { work } = setup();
    const dry = await publish({ root: work, dryRun: true, ...quiet });
    expect(dry.status).toBe("nothing");
  });

  test("reports the conflict the real run would hit", async () => {
    const { work, bare } = await conflictScenario();
    const before = git(bare, "rev-parse", "prod");
    const lines: string[] = [];
    const dry = await publish({ root: work, dryRun: true, log: (line) => lines.push(line) });
    expect(dry.status).toBe("dry-run");
    expect(dry.conflicts).toEqual(["content/writing/seed.md"]);
    expect(lines.join("\n")).toContain("conflict: content/writing/seed.md");
    expect(git(bare, "rev-parse", "prod")).toBe(before);
  });
});

describe("publish command line", () => {
  test("parseArgs accepts --dry-run and nothing else", () => {
    expect(parseArgs([])).toEqual({ dryRun: false });
    expect(parseArgs(["--dry-run"])).toEqual({ dryRun: true });
    expect(() => parseArgs(["--dryrun"])).toThrow(PublishError);
    expect(() => parseArgs(["--dry-run", "extra"])).toThrow("extra");
  });

  test("an unknown flag exits non-zero and publishes nothing, --dry-run changes nothing", () => {
    const { work, bare } = setup();
    const before = git(bare, "rev-parse", "prod");
    put(work, T, ESSAY);
    const script = join(import.meta.dir, "publish.ts");
    const typo = Bun.spawnSync(["bun", script, "--dryrun"], { cwd: work, env: process.env });
    expect(typo.exitCode).toBe(1);
    expect(typo.stderr.toString()).toContain("--dryrun");
    expect(git(bare, "rev-parse", "prod")).toBe(before);
    expect(status(work)).toBe(`?? ${T}`);
    const dry = Bun.spawnSync(["bun", script, "--dry-run"], { cwd: work, env: process.env });
    expect(dry.exitCode).toBe(0);
    expect(dry.stdout.toString()).toContain(T);
    expect(git(bare, "rev-parse", "prod")).toBe(before);
    expect(status(work)).toBe(`?? ${T}`);
  });
});

describe("publish invariants", () => {
  test("assertOnlyContent rejects any path outside content", () => {
    assertOnlyContent(["content/writing/t.md"]);
    expect(() => assertOnlyContent(["content/writing/t.md", "README.md"])).toThrow();
    expect(() => assertOnlyContent(["contentx.ts"])).toThrow();
    expect(() => assertOnlyContent(["content-extra/a.ts"])).toThrow();
  });
});

describe("publish parsers", () => {
  test("parseChanges reads status and path pairs and refuses an odd count", () => {
    expect(parseChanges("A\0content/a.md\0D\0content/b.md\0")).toEqual([
      { status: "A", path: "content/a.md" },
      { status: "D", path: "content/b.md" },
    ]);
    expect(() => parseChanges("A\0content/a.md\0D\0")).toThrow();
  });

  test("parseMergeTree reads the tree and conflict names and checks the exit code", () => {
    const tree = "a".repeat(40);
    expect(parseMergeTree(`${tree}\0`, 0)).toEqual({ tree, conflicts: [] });
    expect(parseMergeTree(`${tree}\0writing/t.md\0\0Auto-merging\0`, 1)).toEqual({
      tree,
      conflicts: ["content/writing/t.md"],
    });
    expect(() => parseMergeTree(`${tree}\0`, 1)).toThrow();
    expect(() => parseMergeTree(`${tree}\0writing/t.md\0\0`, 0)).toThrow();
    expect(() => parseMergeTree("not a tree\0", 0)).toThrow();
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
  const checkPinsScript = join(import.meta.dir, "check-pins.ts");

  function broken(): string {
    const dir = mkdtempSync(join(tmpdir(), "gate-"));
    put(dir, "content/writing/bad.md", "no front matter here");
    return dir;
  }

  test("check-pins exits non-zero on broken content in any mode", () => {
    for (const env of [{}, { VERCEL_ENV: "production" }]) {
      const result = Bun.spawnSync(["bun", checkPinsScript, broken()], {
        env: { ...process.env, ...env },
      });
      expect(result.exitCode).toBe(1);
    }
  });

  test("check-pins passes on a tree with no content even when VERCEL_ENV is production", () => {
    const dir = mkdtempSync(join(tmpdir(), "gate-"));
    const result = Bun.spawnSync(["bun", checkPinsScript, dir], {
      env: { ...process.env, VERCEL_ENV: "production" },
    });
    expect(result.exitCode).toBe(0);
  });

  test("--deploy-only skips unless VERCEL_ENV is production or preview", () => {
    const run = (vercel: string | undefined): number => {
      const env: Record<string, string | undefined> = { ...process.env, VERCEL_ENV: vercel };
      if (vercel === undefined) delete env.VERCEL_ENV;
      return Bun.spawnSync(["bun", checkPinsScript, broken(), "--deploy-only"], {
        env: env as Record<string, string>,
      }).exitCode;
    };
    expect(run(undefined)).toBe(0);
    expect(run("development")).toBe(0);
    expect(run("preview")).toBe(1);
    expect(run("production")).toBe(1);
  });

  test("the web build runs check-pins in deploy-only mode before next build", () => {
    const manifest = JSON.parse(
      readFileSync(join(import.meta.dir, "../apps/web/package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    const build = manifest.scripts.build ?? "";
    expect(build).toContain("check-pins.ts --deploy-only");
    expect(build.indexOf("check-pins")).toBeLessThan(build.indexOf("next build"));
  });

  test("the web build writes the site data before next build and copies no other PDF", () => {
    const manifest = JSON.parse(
      readFileSync(join(import.meta.dir, "../apps/web/package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    const build = manifest.scripts.build ?? "";
    expect(build).toContain("&& bun scripts/site-data.ts && bun --bun next build");
    expect(build).not.toContain("resume-pdf");
  });

  test("the CI workflow passes the token to the pins step and does not force production", () => {
    const workflow = readFileSync(join(import.meta.dir, "../.github/workflows/check.yml"), "utf8");
    expect(workflow).toMatch(/GITHUB_TOKEN: \$\{\{ github\.token \}\}/);
    expect(workflow).not.toContain("VERCEL_ENV");
  });
});
