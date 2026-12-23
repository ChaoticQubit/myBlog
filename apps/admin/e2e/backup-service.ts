import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { EMPTY_ROOT, LOCAL_DB_URL } from "../playwright.config.ts";

/** Runs the backup service beside the dashboard under test, on the same database. */
export default function backupService(): () => void {
  const superuser = process.env.DATABASE_URL_LOCAL ?? "";
  if (superuser === "") return () => {};
  const url = new URL(superuser);
  url.pathname = new URL(LOCAL_DB_URL).pathname;
  const worker = spawn("bun", ["scripts/backup-worker.ts"], {
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: { ...process.env, BACKUP_ROOT: EMPTY_ROOT, DATABASE_URL_LOCAL: url.toString() },
    stdio: "ignore",
  });
  return () => {
    worker.kill();
  };
}
