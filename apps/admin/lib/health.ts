import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadEssays } from "@myblog/content/load";
import type { Connection } from "@myblog/db/client";
import { hookConfigured } from "./deploy.ts";

export type HealthStatus = "ok" | "warn" | "error" | "not built";
export type HealthRow = { key: string; label: string; status: HealthStatus; detail: string };

const STALE_SEARCH_SECONDS = 24 * 60 * 60;
const STALE_SYNC_SECONDS = 7 * 24 * 60 * 60;

function stamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function failure(key: string, label: string, error: unknown): HealthRow {
  const reason = error instanceof Error ? error.message : "unknown error";
  return { key, label, status: "error", detail: `could not be read: ${reason}` };
}

/** The newest GitHub sync batch and how it ended. */
export async function syncRow(connection: Connection): Promise<HealthRow> {
  const label = "GitHub sync";
  const rows = await connection.sql<
    {
      status: string;
      finished: Date | null;
      started: Date;
      count: number;
      error: string | null;
      age: number;
    }[]
  >`select status, finished_at as finished, started_at as started, repository_count as count,
      error, extract(epoch from now() - started_at)::float as age
    from sync_batches order by id desc limit 1`;
  const batch = rows[0];
  if (batch === undefined)
    return { key: "sync", label, status: "not built", detail: "no sync has run yet" };
  const when = stamp(batch.finished ?? batch.started);
  if (batch.status === "complete") {
    const old = batch.age > STALE_SYNC_SECONDS;
    return {
      key: "sync",
      label,
      status: old ? "warn" : "ok",
      detail: `complete at ${when}, ${batch.count} repositories${old ? ", older than 7 days" : ""}`,
    };
  }
  return {
    key: "sync",
    label,
    status: batch.status === "running" ? "warn" : "error",
    detail: `${batch.status} at ${when}${batch.error ? `: ${batch.error.slice(0, 200)}` : ""}`,
  };
}

/** The folder whose essay files the health checks read: MYBLOG_ROOT, else the repository root. */
export function contentRoot(env: Record<string, string | undefined> = process.env): string {
  return env.MYBLOG_ROOT || resolve(process.cwd(), "../..");
}

/** Source pins of published essays as the loader sees them; no network is used. */
export function pinsRow(root: string): HealthRow {
  const label = "Source pins";
  try {
    const { published } = loadEssays({ root, env: { VERCEL_ENV: "production" } });
    const pins = published.reduce((sum, essay) => sum + essay.front.session.sources.length, 0);
    return {
      key: "pins",
      label,
      status: "ok",
      detail: `${pins} pins in ${published.length} published essays load cleanly; run bun run pins:check to verify them against GitHub`,
    };
  } catch (error) {
    return failure("pins", label, error);
  }
}

/** The newest search generation and the age of its newest passage. */
export async function searchRow(connection: Connection): Promise<HealthRow> {
  const label = "Search index";
  const rows = await connection.sql<
    { generation: number | null; passages: number; lag: number | null }[]
  >`select max(generation)::int as generation, count(*)::int as passages,
      extract(epoch from now() - max(indexed_at))::float as lag
    from search_passages where valid`;
  const row = rows[0];
  if (row === undefined || row.passages === 0 || row.generation === null || row.lag === null) {
    return { key: "search", label, status: "not built", detail: "not built" };
  }
  const hours = Math.floor(row.lag / 3600);
  return {
    key: "search",
    label,
    status: row.lag > STALE_SEARCH_SECONDS ? "warn" : "ok",
    detail: `generation ${row.generation}, ${row.passages} passages, newest indexed ${hours} hours ago`,
  };
}

/** The newest file in backups/. */
export function backupRow(root: string): HealthRow {
  const label = "Latest backup";
  const dir = join(root, "backups");
  if (!existsSync(dir))
    return { key: "backup", label, status: "not built", detail: "no backups folder" };
  try {
    const files = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
      .map((entry) => ({ name: entry.name, stat: statSync(join(dir, entry.name)) }))
      .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    const newest = files[0];
    if (newest === undefined)
      return { key: "backup", label, status: "warn", detail: "backups/ is empty" };
    return {
      key: "backup",
      label,
      status: "ok",
      detail: `${newest.name}, ${newest.stat.size} bytes, ${newest.stat.mtime.toISOString()}`,
    };
  } catch (error) {
    return failure("backup", label, error);
  }
}

/** Global chat requests counted in the last 24 hours; visitor rows excluded, never a message. */
export async function budgetRow(connection: Connection): Promise<HealthRow> {
  const label = "Chat budget";
  const rows = await connection.sql<{ total: number; recent: number }[]>`
    select count(*)::int as total,
      coalesce(sum(requests) filter (where window_start > now() - interval '24 hours'), 0)::int as recent
    from chat_budget where scope = 'global'`;
  const row = rows[0];
  if (row === undefined || row.total === 0) {
    return { key: "budget", label, status: "not built", detail: "not built" };
  }
  return {
    key: "budget",
    label,
    status: "ok",
    detail: `${row.recent} requests in the last 24 hours`,
  };
}

/** The last deploy hook result recorded by the admin. */
export async function deployRow(connection: Connection, env = process.env): Promise<HealthRow> {
  const label = "Deploy hook";
  const rows = await connection.sql<
    { at: Date; detail: { ok?: boolean; reason?: string; status?: number } }[]
  >`
    select occurred_at as at, detail from audit_events
    where action = 'deploy.hook' order by id desc limit 1`;
  const last = rows[0];
  const configured = hookConfigured(env);
  if (last === undefined) {
    return {
      key: "deploy",
      label,
      status: configured ? "warn" : "not built",
      detail: configured ? "configured, no deploy yet" : "VERCEL_DEPLOY_HOOK_URL is not set",
    };
  }
  const ok = last.detail.ok === true;
  return {
    key: "deploy",
    label,
    status: ok ? "ok" : "error",
    detail: ok
      ? `triggered at ${stamp(last.at)}, status ${last.detail.status ?? "unknown"}`
      : `failed at ${stamp(last.at)}: ${String(last.detail.reason ?? "unknown").slice(0, 200)}`,
  };
}

/** Gathers every row; one failing source shows an error row and never hides the others. */
export async function gatherHealth(
  connection: Connection,
  root: string,
  env = process.env,
): Promise<HealthRow[]> {
  const guarded = async (key: string, label: string, run: () => Promise<HealthRow>) => {
    try {
      return await run();
    } catch (error) {
      return failure(key, label, error);
    }
  };
  return [
    await guarded("sync", "GitHub sync", () => syncRow(connection)),
    pinsRow(root),
    await guarded("search", "Search index", () => searchRow(connection)),
    backupRow(root),
    await guarded("budget", "Chat budget", () => budgetRow(connection)),
    await guarded("deploy", "Deploy hook", () => deployRow(connection, env)),
  ];
}
