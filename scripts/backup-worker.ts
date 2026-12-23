import { existsSync } from "node:fs";
import { join } from "node:path";
import { clearQueue, serveBackups } from "../packages/db/src/backup-queue";
import { SUPABASE_HOSTS } from "../packages/db/src/hosted";
import { recoverJobs, takeJob } from "../packages/db/src/hosted-state";
import { SUPABASE_ROOT_CA } from "../packages/db/src/supabase-ca";
import { backup, type Deps, realRun, stamp } from "./db";
import { backUpInUse, type HostedDeps, runJob, sentence } from "./hosted";

const POLL_MS = 250;
const root = process.env.BACKUP_ROOT || join(import.meta.dir, "..");
const dir = join(root, "backups");
const hostedDir = process.env.MYBLOG_HOSTED_DIR || "";
const log = (line: string) => console.log(line);
const deps: Deps = {
  run: realRun,
  env: process.env,
  dotenv: () => ({}),
  now: () => new Date(),
  root,
  log,
};
const hosted: HostedDeps = {
  root,
  dir: hostedDir,
  connections: join(root, "secrets", "connections.json"),
  localUrl: process.env.DATABASE_URL_LOCAL ?? "",
  hostSuffix: SUPABASE_HOSTS,
  rootPem: SUPABASE_ROOT_CA,
  run: realRun,
  now: () => new Date(),
  log,
};

function make(): void {
  if (hostedDir !== "") {
    backUpInUse(hosted);
  } else {
    while (existsSync(join(dir, `local-${stamp(deps.now())}.sql`))) Bun.sleepSync(POLL_MS);
    backup(deps, "local");
  }
}

process.umask(0o077);
clearQueue(dir);
if (hostedDir !== "") recoverJobs(hostedDir);
console.log("backup: waiting for requests");
for (;;) {
  serveBackups(dir, make);
  const verb = hostedDir === "" ? null : takeJob(hostedDir);
  if (verb !== null) {
    try {
      runJob(hosted, verb);
    } catch (error) {
      console.error(`${verb}: ${sentence(error)}`);
    }
  }
  await Bun.sleep(POLL_MS);
}
