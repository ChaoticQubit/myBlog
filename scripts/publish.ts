import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { PinClientOptions } from "../packages/content/src/resolve";
import { checkPins } from "./check-pins";
import { reindex as defaultReindex, type Reindex } from "./reindex";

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
  sync?: "fast-forward" | "merge";
};

const MESSAGE = "chore(content): publish essays";
const SYNC_MESSAGE = "chore(content): sync published essays from prod";

function git(
  root: string,
  args: string[],
  env: Record<string, string> = {},
  keepSpace = false,
): string {
  const result = Bun.spawnSync(["git", ...args], { cwd: root, env: { ...process.env, ...env } });
  if (result.exitCode !== 0) {
    throw new PublishError(`git ${args.join(" ")} failed: ${result.stderr.toString().trim()}`);
  }
  const out = result.stdout.toString();
  return keepSpace ? out : out.trim();
}

function dirtyPaths(root: string): string[] {
  const raw = git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], {}, true);
  const entries = raw.split("\0").filter((entry) => entry.length > 0);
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

/**
 * Publish essays: validate content and pins, put one content-only commit on
 * top of the remote prod tip, push it without force, then bring it into local
 * dev by fast-forward or a merge commit and call the reindex hook. A dry run
 * prints the plan from local state and touches nothing, network included.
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

  const dirty = dirtyPaths(root);
  const outside = dirty.filter((path) => !path.startsWith("content/"));
  if (outside.length > 0) {
    throw new PublishError(`uncommitted changes outside content/: ${outside.join(", ")}`);
  }

  const failures = await checkPins(root, true, options.pinClient);
  if (failures.length > 0) {
    const lines = failures.map((f) => `${f.essay} pin ${f.pin}: ${f.reason}`);
    throw new PublishError(`check-pins failed:\n${lines.join("\n")}`);
  }

  const head = git(root, ["rev-parse", "HEAD"]);
  const scratch = mkdtempSync(join(tmpdir(), "publish-index-"));
  try {
    const env = { GIT_INDEX_FILE: join(scratch, "index") };
    const contentTree = (base: string): string => {
      git(root, ["read-tree", base], env);
      git(root, ["rm", "-rf", "--cached", "-q", "--ignore-unmatch", "--", "content"], env);
      git(root, ["add", "-A", "--", "content"], env);
      return git(root, ["write-tree"], env);
    };
    const changedFiles = (base: string, tree: string): string[] => {
      const files = git(root, ["diff-tree", "-r", "--name-only", "--no-renames", base, tree])
        .split("\n")
        .filter((line) => line.length > 0);
      assert.ok(
        files.every((file) => file.startsWith("content/")),
        "publish commit must touch only content/",
      );
      return files;
    };

    if (options.dryRun) {
      const files = changedFiles(head, contentTree(head));
      if (files.length === 0) {
        log("nothing to publish: content/ has no changes");
        return { status: "nothing", files: [] };
      }
      log(`dry run: would commit ${files.length} file(s) onto ${remote}/prod and sync dev`);
      for (const file of files) log(`  ${file}`);
      log(`  message: ${MESSAGE}`);
      return { status: "dry-run", files };
    }

    git(root, ["fetch", "-q", remote, "refs/heads/prod"]);
    const oldProd = git(root, ["rev-parse", "FETCH_HEAD"]);
    assert.match(oldProd, /^[0-9a-f]{40}$/);
    const tree = contentTree(oldProd);
    const files = changedFiles(oldProd, tree);
    if (files.length === 0) {
      log("nothing to publish: content/ has no changes");
      return { status: "nothing", files: [] };
    }

    const commit = git(root, ["commit-tree", tree, "-p", oldProd, "-m", MESSAGE]);
    assert.match(commit, /^[0-9a-f]{40}$/);
    try {
      git(root, ["push", "-q", remote, `${commit}:refs/heads/prod`]);
    } catch (error) {
      throw new PublishError(
        `push to ${remote}/prod rejected, prod may have moved during the run; nothing changed, run publish again\n${error instanceof Error ? error.message : String(error)}`,
      );
    }
    log(`published ${files.length} file(s) as ${commit.slice(0, 7)} on ${remote}/prod`);

    git(root, ["checkout", "-q", "HEAD", "--", "content"]);
    git(root, ["clean", "-fdq", "--", "content"]);
    let sync: "fast-forward" | "merge";
    if (head === oldProd) {
      git(root, ["merge", "-q", "--ff-only", commit]);
      sync = "fast-forward";
    } else {
      try {
        git(root, ["merge", "-q", "--no-ff", "-m", SYNC_MESSAGE, commit]);
      } catch (error) {
        const merging = Bun.spawnSync(["git", "rev-parse", "-q", "--verify", "MERGE_HEAD"], {
          cwd: root,
        });
        if (merging.exitCode === 0) git(root, ["merge", "--abort"]);
        throw new PublishError(
          `${remote}/prod already holds the published essays (${commit.slice(0, 7)}) but merging it into dev conflicted; the merge was aborted and dev is unchanged. Merge ${commit} into dev by hand.\n${error instanceof Error ? error.message : String(error)}`,
        );
      }
      sync = "merge";
    }
    log(`dev synced by ${sync}`);
    await hook({ commit, changed: files });
    return { status: "published", commit, files, sync };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const dryRun = process.argv.includes("--dry-run");
  try {
    await publish({ root: process.cwd(), dryRun });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
