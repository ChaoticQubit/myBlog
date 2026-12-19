import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkPins } from "./check-pins";
import { reindex as defaultReindex, type Reindex } from "./reindex";

export class PublishError extends Error {}

export type PublishOptions = {
  root: string;
  dryRun?: boolean;
  remote?: string;
  log?: (line: string) => void;
  reindex?: Reindex;
};

export type PublishResult = {
  status: "published" | "nothing" | "dry-run";
  commit?: string;
  files: string[];
};

const MESSAGE = "chore(content): publish essays";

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
 * Publish essays: validate content and pins, then put one content-only commit
 * on top of the remote prod, push it without force, fast-forward local dev to
 * it and call the reindex hook. A dry run stops after printing the plan.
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

  const head = git(root, ["rev-parse", "HEAD"]);
  const remoteLine = git(root, ["ls-remote", remote, "refs/heads/prod"]);
  const remoteProd = remoteLine.split(/\s+/)[0] ?? "";
  if (remoteProd !== head) {
    throw new PublishError(
      `not a fast-forward: local dev ${head.slice(0, 7)} differs from ${remote}/prod ${remoteProd.slice(0, 7) || "(missing)"}; bring dev and prod level first`,
    );
  }

  if (dirty.length === 0) {
    log("nothing to publish: content/ has no changes");
    return { status: "nothing", files: [] };
  }

  const failures = await checkPins(root, true);
  if (failures.length > 0) {
    const lines = failures.map((f) => `${f.essay} pin ${f.pin}: ${f.reason}`);
    throw new PublishError(`check-pins failed:\n${lines.join("\n")}`);
  }

  const scratch = mkdtempSync(join(tmpdir(), "publish-index-"));
  try {
    const env = { GIT_INDEX_FILE: join(scratch, "index") };
    git(root, ["read-tree", head], env);
    git(root, ["rm", "-r", "--cached", "-q", "--ignore-unmatch", "--", "content"], env);
    git(root, ["add", "-A", "--", "content"], env);
    const tree = git(root, ["write-tree"], env);
    const files = git(root, ["diff-tree", "-r", "--name-only", "--no-renames", head, tree])
      .split("\n")
      .filter((line) => line.length > 0);
    assert.ok(
      files.every((file) => file.startsWith("content/")),
      "publish commit must touch only content/",
    );
    if (files.length === 0) {
      log("nothing to publish: content/ has no changes");
      return { status: "nothing", files: [] };
    }

    if (options.dryRun) {
      log(`dry run: would commit ${files.length} file(s) to ${remote}/prod and fast-forward dev`);
      for (const file of files) log(`  ${file}`);
      log(`  message: ${MESSAGE}`);
      return { status: "dry-run", files };
    }

    const commit = git(root, ["commit-tree", tree, "-p", head, "-m", MESSAGE]);
    assert.match(commit, /^[0-9a-f]{40}$/);
    git(root, ["push", remote, `${commit}:refs/heads/prod`]);
    git(root, ["reset", "--hard", "-q", commit]);
    log(`published ${files.length} file(s) as ${commit.slice(0, 7)}`);
    await hook({ commit, changed: files });
    return { status: "published", commit, files };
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
