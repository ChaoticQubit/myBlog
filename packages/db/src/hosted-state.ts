import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export const VERBS = ["check", "setup", "copy", "switch", "back"] as const;
export type Verb = (typeof VERBS)[number];
export type StepState = "waiting" | "running" | "done" | "failed";
export type Step = { readonly title: string; state: StepState };
export type Job = {
  readonly verb: Verb;
  state: "running" | "done" | "failed";
  words: string;
  readonly steps: Step[];
};
export type Copy = {
  readonly at: string;
  readonly equal: boolean;
  readonly tables: number;
  readonly rows: number;
};
/** What the helper knows about the hosted database. Only the helper writes it; it holds no secret. */
export type HostedState = {
  version: 1;
  ref: string;
  use: "local" | "hosted";
  setUp: boolean;
  baseline: Record<string, string> | null;
  /** What a copy was about to write, kept until it is compared, so a lost answer is recognised. */
  sending?: Record<string, string>;
  copy: Copy | null;
  job: Job | null;
};

export const STATE_FILE = "state.json";
export const ROOT_FILE = "root.crt";
const JOB = /^\.job-(check|setup|copy|switch|back)-[0-9a-f-]{36}$/;

export const freshState = (ref: string): HostedState => ({
  version: 1,
  ref,
  use: "local",
  setUp: false,
  baseline: null,
  copy: null,
  job: null,
});

/** Null when no job has run yet. Trips on a file that cannot be read or is not a state. */
export function readState(dir: string): HostedState | null {
  let text: string;
  try {
    text = readFileSync(join(dir, STATE_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error("the database state file cannot be read");
  }
  const state = JSON.parse(text) as HostedState;
  assert(
    state.version === 1 &&
      typeof state.ref === "string" &&
      (state.use === "local" || state.use === "hosted") &&
      typeof state.setUp === "boolean" &&
      (state.job === null || Array.isArray(state.job?.steps)),
    "the database state file is damaged",
  );
  return state;
}

export function writeState(dir: string, state: HostedState): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temporary = join(dir, `.state-${randomUUID()}`);
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, join(dir, STATE_FILE));
}

/**
 * Asks the helper to run one of its fixed jobs, by the name of an empty file. False when no helper
 * takes it, and then the request is withdrawn.
 */
export async function askJob(
  dir: string,
  verb: Verb,
  { claimMs = 5000, pollMs = 50 } = {},
): Promise<boolean> {
  assert(VERBS.includes(verb), "an unknown job was asked for");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `.job-${verb}-${randomUUID()}`);
  writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  const started = Date.now();
  while (Date.now() - started < claimMs) {
    if (!existsSync(file)) return true;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  try {
    unlinkSync(file);
    return false;
  } catch {
    return true;
  }
}

/** Takes one waiting job off the queue. Any other file name is left alone. */
export function takeJob(dir: string): Verb | null {
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const verb = JOB.exec(name)?.[1] as Verb | undefined;
    if (verb === undefined) continue;
    try {
      unlinkSync(join(dir, name));
    } catch {
      continue;
    }
    return verb;
  }
  return null;
}

/** For a helper that starts: drops old requests and says a job it left running has failed. */
export function recoverJobs(dir: string): void {
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    if (JOB.test(name) || name.startsWith(".state-")) rmSync(join(dir, name), { force: true });
  }
  const state = readState(dir);
  if (state?.job?.state !== "running") return;
  state.job.state = "failed";
  state.job.words = "The helper stopped during this step. Run it again.";
  for (const step of state.job.steps) if (step.state === "running") step.state = "failed";
  writeState(dir, state);
}
