import { join } from "node:path";
import { type BackupOutcome, lastBackup, requestBackup } from "@myblog/db/backup-queue";
import { contentRoot } from "./health.ts";

const backupsDir = () => join(contentRoot(), "backups");

export const backUp = (): Promise<BackupOutcome> => requestBackup(backupsDir());

export const lastBackupAt = (): string | null => lastBackup(backupsDir())?.toISOString() ?? null;
