import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { type Connection, connect } from "@myblog/db/client";

export type Target = "local" | "prod";
export type Env = Record<string, string | undefined>;
export type Resolved = { target: Target; url: string };

const LOCAL_URL_VAR = "DATABASE_URL_OWNER_ADMIN";
const PROD_URL_VAR = "PROD_OWNER_ADMIN_URL";

/**
 * Parses the content of the target file.
 * Empty content is local; anything other than local or prod is rejected, never guessed.
 */
export function parseTarget(raw: string): Target {
  const value = raw.trim();
  if (value === "" || value === "local") return "local";
  assert(value === "prod", `unknown admin target "${value}"`);
  return "prod";
}

export function isTarget(value: unknown): value is Target {
  return value === "local" || value === "prod";
}

export function targetFilePath(env: Env = process.env, cwd: string = process.cwd()): string {
  return env.ADMIN_TARGET_FILE || resolve(cwd, "../../.admin-target");
}

/** Reads the target file; a missing file means local. */
export function readTarget(file: string): Target {
  return existsSync(file) ? parseTarget(readFileSync(file, "utf8")) : "local";
}

/**
 * Rewrites the target file atomically.
 * Prod is refused, and nothing is written, while PROD_OWNER_ADMIN_URL is unset.
 */
export function writeTarget(file: string, target: Target, env: Env = process.env): void {
  assert(isTarget(target), `unknown admin target "${String(target)}"`);
  assert(target !== "prod" || (env[PROD_URL_VAR] ?? "") !== "", `${PROD_URL_VAR} is not set`);
  const staging = `${file}.${process.pid}.tmp`;
  writeFileSync(staging, `${target}\n`, { mode: 0o600 });
  renameSync(staging, file);
}

/** Trips when the chosen URL is not the one configured for the resolved target. */
export function assertUrlMatchesTarget(target: Target, url: string, env: Env): void {
  const expected = env[target === "prod" ? PROD_URL_VAR : LOCAL_URL_VAR] ?? "";
  assert(expected !== "", `${target === "prod" ? PROD_URL_VAR : LOCAL_URL_VAR} is not set`);
  assert(url === expected, `the ${target} target must use its own owner_admin connection string`);
}

/** The single place that turns the target file and the environment into a target and a URL. */
export function resolveTarget(
  env: Env = process.env,
  file: string = targetFilePath(env),
): Resolved {
  const target = readTarget(file);
  const url = (target === "prod" ? env[PROD_URL_VAR] : env[LOCAL_URL_VAR]) ?? "";
  assertUrlMatchesTarget(target, url, env);
  return { target, url };
}

/** Opens the owner_admin pool for the resolved target; the connection is lazy. */
export function connectResolved(resolved: Resolved, env: Env = process.env): Connection {
  assertUrlMatchesTarget(resolved.target, resolved.url, env);
  return connect("owner_admin", { ...env, [LOCAL_URL_VAR]: resolved.url });
}
