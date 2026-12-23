import { existsSync } from "node:fs";
import { join } from "node:path";
import { clearQueue, serveBackups } from "../packages/db/src/backup-queue";
import { backup, type Deps, realRun, stamp } from "./db";

const POLL_MS = 250;
const root = process.env.BACKUP_ROOT || join(import.meta.dir, "..");
const dir = join(root, "backups");
const deps: Deps = {
  run: realRun,
  env: process.env,
  dotenv: () => ({}),
  now: () => new Date(),
  root,
  log: (line) => console.log(line),
};

function make(): void {
  while (existsSync(join(dir, `local-${stamp(deps.now())}.sql`))) Bun.sleepSync(POLL_MS);
  backup(deps, "local");
}

process.umask(0o077);
clearQueue(dir);
console.log("backup: waiting for requests");
for (;;) {
  serveBackups(dir, make);
  await Bun.sleep(POLL_MS);
}
