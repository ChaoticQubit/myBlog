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

const BACKUP = /^(?:local|prod)-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z\.sql$/;
const QUEUE = /^\.(ask|busy|done|part)-/;

export type BackupOutcome = "done" | "failed" | "not_running";

export type Waits = { claimMs?: number; doneMs?: number; pollMs?: number };

/**
 * Asks the backup service for one database backup and waits for its answer. The request is an
 * empty file in the backups folder, so the asker passes it nothing and needs no credential.
 */
export async function requestBackup(
  dir: string,
  { claimMs = 15_000, doneMs = 120_000, pollMs = 100 }: Waits = {},
): Promise<BackupOutcome> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const ask = join(dir, `.ask-${id}`);
  const done = join(dir, `.done-${id}`);
  writeFileSync(ask, "", { flag: "wx", mode: 0o600 });
  const started = Date.now();
  while (Date.now() - started < doneMs) {
    if (existsSync(done)) {
      const outcome = readFileSync(done, "utf8") === "done" ? "done" : "failed";
      rmSync(done, { force: true });
      return outcome;
    }
    if (Date.now() - started > claimMs && existsSync(ask)) {
      try {
        unlinkSync(ask);
        return "not_running";
      } catch {}
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  rmSync(ask, { force: true });
  return "failed";
}

/** Removes the requests and answers of an earlier run. Backups stay. */
export function clearQueue(dir: string): void {
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    if (QUEUE.test(name)) rmSync(join(dir, name), { force: true });
  }
}

/** Answers every waiting request with one backup, and says how many there were. */
export function serveBackups(dir: string, make: () => void): number {
  if (!existsSync(dir)) return 0;
  const ids = readdirSync(dir)
    .filter((name) => name.startsWith(".ask-"))
    .map((name) => name.slice(".ask-".length));
  const claimed = ids.filter((id) => {
    try {
      renameSync(join(dir, `.ask-${id}`), join(dir, `.busy-${id}`));
      return true;
    } catch {
      return false;
    }
  });
  if (claimed.length === 0) return 0;
  let outcome: BackupOutcome = "done";
  try {
    make();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    outcome = "failed";
  }
  for (const id of claimed) {
    writeFileSync(join(dir, `.part-${id}`), outcome, { mode: 0o600 });
    renameSync(join(dir, `.part-${id}`), join(dir, `.done-${id}`));
    rmSync(join(dir, `.busy-${id}`), { force: true });
  }
  return claimed.length;
}

/** When the newest finished backup in the folder was made, read from its name. */
export function lastBackup(dir: string): Date | null {
  const stamps = (existsSync(dir) ? readdirSync(dir) : []).flatMap((name) => {
    const found = BACKUP.exec(name);
    if (!found) return [];
    const [, year, month, day, hour, minute, second] = found.map(Number);
    return [Date.UTC(year!, month! - 1, day, hour, minute, second)];
  });
  return stamps.length === 0 ? null : new Date(Math.max(...stamps));
}
