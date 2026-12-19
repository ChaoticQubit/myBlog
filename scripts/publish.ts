import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { PinClientOptions } from "../packages/content/src/resolve";
import { checkPins } from "./check-pins";
import { reindex as defaultReindex, type Reindex, reindexProd } from "./reindex";

export class PublishError extends Error {}

export type PublishOptions = {
  root: string;
  dryRun?: boolean;
  remote?: string;
  log?: (line: string) => void;
  reindex?: Reindex;
  pinClient?: PinClientOptions;
};

export type PublishResult = {
  status: "published" | "nothing" | "dry-run";
  commit?: string;
  files: string[];
  conflicts?: string[];
};

export type Change = { status: string; path: string };

const MESSAGE = "chore(content): publish essays";
const TRAILER = "Published-From";
const PROD_REF = "refs/publish/prod";
const IN_PROGRESS: [string, string][] = [
  ["MERGE_HEAD", "merge"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
];

type GitOptions = { env?: Record<string, string>; input?: string; keepSpace?: boolean };

function run(root: string, args: string[], options: GitOptions = {}) {
  return Bun.spawnSync(["git", ...args], {
    cwd: root,
    env: { ...process.env, ...options.env },
    stdin: options.input === undefined ? undefined : Buffer.from(options.input),
  });
}

function git(root: string, args: string[], options: GitOptions = {}): string {
  const result = run(root, args, options);
  if (result.exitCode !== 0) {
    throw new PublishError(`git ${args.join(" ")} failed: ${result.stderr.toString().trim()}`);
  }
  const out = result.stdout.toString();
  return options.keepSpace ? out : out.trim();
}

function nulList(text: string): string[] {
  return text.split("\0").filter((entry) => entry.length > 0);
}

function dirtyPaths(root: string): string[] {
  const entries = nulList(
    git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { keepSpace: true }),
  );
  const paths: string[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index] as string;
    paths.push(entry.slice(3));
    if (entry[0] === "R" || entry[0] === "C") {
      index++;
      paths.push(entries[index] as string);
    }
  }
  return paths;
}

/** Parse `diff-tree -z --name-status` output, which comes in status and path pairs. */
export function parseChanges(raw: string): Change[] {
  const parts = nulList(raw);
  assert.equal(parts.length % 2, 0, "diff-tree -z output must come in status and path pairs");
  const changes: Change[] = [];
  for (let index = 0; index < parts.length; index += 2) {
    changes.push({ status: parts[index] as string, path: parts[index + 1] as string });
  }
  return changes;
}

/**
 * Invariant of the whole command: a change set headed for prod holds only
 * paths under `content/`. Compared by prefix with the slash, so `contentx.ts`
 * and `content-extra/` do not pass.
 */
export function assertOnlyContent(paths: string[]): void {
  for (const path of paths) {
    assert.ok(path.startsWith("content/"), `publish commit must touch only content/, got ${path}`);
  }
}

/** Accept `--dry-run` and nothing else, so a typo never becomes a real publish. */
export function parseArgs(argv: string[]): { dryRun: boolean } {
  let dryRun = false;
  for (const arg of argv) {
    if (arg !== "--dry-run") {
      throw new PublishError(`unknown argument ${arg}; usage: bun run publish [--dry-run]`);
    }
    dryRun = true;
  }
  return { dryRun };
}

function refuseUnfinishedWork(root: string): void {
  for (const [name, label] of IN_PROGRESS) {
    const path = resolve(root, git(root, ["rev-parse", "--git-path", name]));
    if (existsSync(path)) {
      throw new PublishError(`a ${label} is in progress; finish or abort it before publishing`);
    }
  }
}

function fetchProd(root: string, remote: string): string {
  const url = git(root, ["remote", "get-url", remote]);
  const result = run(root, [
    "fetch",
    "-q",
    "--no-tags",
    "--no-write-fetch-head",
    url,
    `+refs/heads/prod:${PROD_REF}`,
  ]);
  if (result.exitCode !== 0) {
    const message = result.stderr.toString().trim();
    if (message.includes("couldn't find remote ref")) {
      throw new PublishError(`${remote} has no prod branch; create it before the first publish`);
    }
    throw new PublishError(`could not fetch ${remote}/prod: ${message}`);
  }
  return git(root, ["rev-parse", "--verify", `${PROD_REF}^{commit}`]);
}

/**
 * The dev commit whose `content/` prod already reflects. It is the newest dev
 * commit named by a `Published-From` trailer on prod's first-parent history
 * that is an ancestor of dev and not older than the fork point, else the fork
 * point itself. Only changes dev made after it are sent to prod.
 */
function publishedBase(root: string, prodTip: string, head: string, fork: string): string {
  const named = git(root, [
    "log",
    "--first-parent",
    "-n",
    "200",
    "--format=%H",
    `--grep=^${TRAILER}: `,
    prodTip,
  ])
    .split("\n")
    .filter((line) => line.length > 0);
  for (const sha of named) {
    const value = git(root, [
      "log",
      "-1",
      `--format=%(trailers:key=${TRAILER},valueonly)`,
      sha,
    ]).trim();
    if (!/^[0-9a-f]{40,64}$/.test(value)) continue;
    if (run(root, ["cat-file", "-e", `${value}^{commit}`]).exitCode !== 0) continue;
    if (run(root, ["merge-base", "--is-ancestor", value, head]).exitCode !== 0) continue;
    if (run(root, ["merge-base", "--is-ancestor", sha, head]).exitCode === 0) return fork;
    if (run(root, ["merge-base", "--is-ancestor", value, fork]).exitCode === 0) return fork;
    return value;
  }
  return fork;
}

/**
 * Parse `git merge-tree --write-tree -z --name-only`: the merged tree, then the conflicted
 * names up to an empty field. Exit 1 must come with names and exit 0 with none.
 */
export function parseMergeTree(
  raw: string,
  exitCode: number,
): { tree: string; conflicts: string[] } {
  const fields = raw.split("\0");
  const tree = fields[0] as string;
  assert.match(tree, /^[0-9a-f]{40,64}$/, "merge-tree must print a tree id first");
  const conflicts: string[] = [];
  for (let at = 1; at < fields.length && fields[at] !== ""; at++) {
    conflicts.push(`content/${fields[at]}`);
  }
  assert.equal(exitCode === 1, conflicts.length > 0, "merge-tree exit and conflict names agree");
  return { tree, conflicts };
}

function subtree(root: string, rev: string, empty: string): string {
  const result = run(root, ["rev-parse", "--verify", "-q", `${rev}:content`]);
  return result.exitCode === 0 ? result.stdout.toString().trim() : empty;
}

/**
 * Publish essays: commit uncommitted `content/` on dev, then put on prod the three-way merge of
 * dev's content changes since the last published dev commit into prod's content. Prod is fetched
 * into a private ref and pushed with an explicit lease, then dev is pushed fast-forward only; dev is never merged or reset. A dry run
 * prints the same files and conflicts, may fetch and look up pins, and writes no ref but prod's.
 */
export async function publish(options: PublishOptions): Promise<PublishResult> {
  const root = resolve(options.root);
  const remote = options.remote ?? "origin";
  const log = options.log ?? console.log;
  const hook = options.reindex ?? defaultReindex;

  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== "dev") {
    throw new PublishError(`publish runs on branch dev, not ${branch}`);
  }
  refuseUnfinishedWork(root);
  const dirty = dirtyPaths(root);
  const outside = dirty.filter((path) => !path.startsWith("content/"));
  if (outside.length > 0) {
    throw new PublishError(`uncommitted changes outside content/: ${outside.join(", ")}`);
  }
  const contentDirty = dirty.length > 0;

  const prodTip = fetchProd(root, remote);
  const head = git(root, ["rev-parse", "HEAD"]);
  const scratch = mkdtempSync(join(tmpdir(), "publish-"));
  try {
    const index = (name: string) => ({ GIT_INDEX_FILE: join(scratch, name) });
    const empty = git(root, ["hash-object", "-t", "tree", "-w", "--stdin"], { input: "" });

    const devIndex = index("dev-index");
    git(root, ["read-tree", head], { env: devIndex });
    if (contentDirty) git(root, ["add", "-A", "--", "content"], { env: devIndex });
    const devTree = git(root, ["write-tree"], { env: devIndex });
    const headTree = git(root, ["rev-parse", `${head}^{tree}`]);

    const forkPoint = run(root, ["merge-base", prodTip, head]);
    if (forkPoint.exitCode !== 0) {
      throw new PublishError(`dev and ${remote}/prod share no history`);
    }
    const base = publishedBase(root, prodTip, head, forkPoint.stdout.toString().trim());
    const ident = {
      GIT_AUTHOR_NAME: "publish",
      GIT_AUTHOR_EMAIL: "publish@invalid",
      GIT_COMMITTER_NAME: "publish",
      GIT_COMMITTER_EMAIL: "publish@invalid",
    };
    const scratchCommit = (tree: string, parent?: string): string =>
      git(root, ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", "publish scratch"], {
        env: ident,
      });
    const baseCommit = scratchCommit(subtree(root, base, empty));
    const merged = run(root, [
      "merge-tree",
      "--write-tree",
      "-z",
      "--name-only",
      scratchCommit(subtree(root, prodTip, empty), baseCommit),
      scratchCommit(subtree(root, devTree, empty), baseCommit),
    ]);
    if (merged.exitCode !== 0 && merged.exitCode !== 1) {
      throw new PublishError(`git merge-tree failed: ${merged.stderr.toString().trim()}`);
    }
    const fields = merged.stdout.toString().split("\0");
    const mergedContent = fields[0] as string;
    assert.match(mergedContent, /^[0-9a-f]{40,64}$/);
    const conflictPaths: string[] = [];
    for (let at = 1; at < fields.length && fields[at] !== ""; at++) {
      conflictPaths.push(`content/${fields[at]}`);
    }
    assert.equal(
      merged.exitCode === 1,
      conflictPaths.length > 0,
      "merge-tree exit and names agree",
    );

    if (conflictPaths.length > 0) {
      if (options.dryRun) {
        log(`dry run: ${conflictPaths.length} conflict(s) the real run would hit`);
        for (const path of conflictPaths) log(`  conflict: ${path}`);
        return { status: "dry-run", files: [], conflicts: conflictPaths };
      }
      throw new PublishError(
        `content on dev conflicts with content on ${remote}/prod: ${conflictPaths.join(", ")}\n` +
          `nothing changed; run git fetch ${remote} && git merge ${remote}/prod on dev, resolve, and publish again`,
      );
    }

    const prodIndex = index("prod-index");
    git(root, ["read-tree", prodTip], { env: prodIndex });
    git(root, ["rm", "-r", "--cached", "-f", "-q", "--ignore-unmatch", "--", "content"], {
      env: prodIndex,
    });
    if (mergedContent !== empty) {
      git(root, ["read-tree", "--prefix=content/", mergedContent], { env: prodIndex });
    }
    const prodTree = git(root, ["write-tree"], { env: prodIndex });
    const changes = parseChanges(
      git(root, ["diff-tree", "-r", "-z", "--name-status", "--no-renames", prodTip, prodTree], {
        keepSpace: true,
      }),
    );
    const files = changes.map((change) => change.path);
    assertOnlyContent(files);
    if (files.length === 0) {
      log("nothing to publish: prod already holds every content change on dev");
      return { status: "nothing", files: [] };
    }

    const names = git(root, ["ls-files", "-z", "--", "content"], {
      env: prodIndex,
      keepSpace: true,
    });
    const checkRoot = join(scratch, "tree");
    git(root, ["checkout-index", "-f", "-z", "--stdin", `--prefix=${checkRoot}/`], {
      env: prodIndex,
      input: names,
    });
    const failures = await checkPins(checkRoot, options.pinClient);
    if (failures.length > 0) {
      const lines = failures.map((f) => `${f.essay} pin ${f.pin}: ${f.reason}`);
      throw new PublishError(`check-pins failed:\n${lines.join("\n")}`);
    }

    if (options.dryRun) {
      log(`dry run: would publish ${files.length} file(s) onto ${remote}/prod`);
      if (devTree !== headTree) log("  would first commit the uncommitted content/ changes on dev");
      for (const change of changes) log(`  ${change.status} ${change.path}`);
      log(`  message: ${MESSAGE}`);
      return { status: "dry-run", files, conflicts: [] };
    }

    let published = head;
    if (devTree !== headTree) {
      published = git(root, ["commit-tree", devTree, "-p", head, "-m", MESSAGE]);
      git(root, ["update-ref", "-m", `publish: ${MESSAGE}`, "HEAD", published, head]);
      git(root, ["reset", "-q", "HEAD", "--", "content"]);
    }

    const commit = git(root, [
      "commit-tree",
      prodTree,
      "-p",
      prodTip,
      "-m",
      `${MESSAGE}\n\n${TRAILER}: ${published}`,
    ]);
    try {
      git(root, [
        "push",
        "-q",
        `--force-with-lease=refs/heads/prod:${prodTip}`,
        remote,
        `${commit}:refs/heads/prod`,
      ]);
    } catch (error) {
      throw new PublishError(
        `push to ${remote}/prod rejected, prod may have moved during the run; prod is unchanged and your content is committed on dev, run publish again\n${error instanceof Error ? error.message : String(error)}`,
      );
    }
    log(`published ${files.length} file(s) as ${commit.slice(0, 7)} on ${remote}/prod`);

    try {
      git(root, ["push", "-q", remote, "dev:refs/heads/dev"]);
    } catch (error) {
      throw new PublishError(
        `prod is live (${commit.slice(0, 7)} on ${remote}/prod) but git push ${remote} dev failed: ${error instanceof Error ? error.message : String(error)}\nthe reindex hook did not run; fetch ${remote}, merge ${remote}/dev into dev, and run git push ${remote} dev`,
      );
    }

    const ahead = git(root, [
      "rev-list",
      "--count",
      "--first-parent",
      `HEAD..${prodTip}`,
      `--grep=^${TRAILER}: `,
      "--invert-grep",
      "--",
      "content",
    ]);
    if (Number(ahead) > 0) {
      log(
        `${remote}/prod holds ${ahead} content commit(s) dev lacks: git fetch ${remote} && git merge ${remote}/prod`,
      );
    }

    try {
      await hook({ commit, changed: files });
    } catch (error) {
      throw new PublishError(
        `published ${files.length} file(s) as ${commit.slice(0, 7)} on ${remote}/prod, but the reindex hook failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return { status: "published", commit, files };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const { dryRun } = parseArgs(process.argv.slice(2));
    const result = await publish({ root: process.cwd(), dryRun, reindex: reindexProd });
    if (result.conflicts && result.conflicts.length > 0) process.exit(1);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
