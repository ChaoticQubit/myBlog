import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { type Connection, connect } from "@myblog/db/client";

export type Target = "local" | "prod";
export type Env = Record<string, string | undefined>;
export type Resolved = { target: Target; url: string };

const LOCAL_URL_VAR = "DATABASE_URL_OWNER_ADMIN";
const PROD_URL_VAR = "PROD_OWNER_ADMIN_URL";
const LOCAL_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "db", "[::1]"]);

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

export type CurrentTarget = Target | "invalid";
export type DisplayedCheck = "ok" | "stale" | "invalid";

/**
 * Compares the target a page displayed with the target now in force.
 * A page may also have displayed the invalid state. Anything else that is not exactly
 * local, prod or invalid is refused as invalid; a write must never go ahead on it.
 */
export function checkDisplayedTarget(shown: unknown, current: CurrentTarget): DisplayedCheck {
  if (!isTarget(shown) && shown !== "invalid") return "invalid";
  return shown === current ? "ok" : "stale";
}

/** Trips unless a local target resolves to a local host and a prod target to a remote one. */
export function assertHostKind(target: Target, url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    assert.fail("the admin connection string is not a valid URL");
  }
  assert(
    !parsed.searchParams.has("host") && !parsed.searchParams.has("hostaddr"),
    "the admin connection string must not override its host in the query",
  );
  const local = LOCAL_HOSTS.has(parsed.hostname);
  assert(
    target === "local" ? local : !local,
    target === "local"
      ? "the local target must point at a local host"
      : "the prod target must not be a local host",
  );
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
 * Prod is refused, and nothing is written, while PROD_OWNER_ADMIN_URL is unset or local.
 * The staging file has a random name and is created exclusively.
 */
export function writeTarget(file: string, target: Target, env: Env = process.env): void {
  assert(isTarget(target), `unknown admin target "${String(target)}"`);
  assert(target !== "prod" || (env[PROD_URL_VAR] ?? "") !== "", `${PROD_URL_VAR} is not set`);
  if (target === "prod") assertHostKind("prod", env[PROD_URL_VAR] ?? "");
  const staging = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  writeFileSync(staging, `${target}\n`, { flag: "wx", mode: 0o600 });
  try {
    renameSync(staging, file);
  } catch (error) {
    unlinkSync(staging);
    throw error;
  }
}

/** Trips when the chosen URL is not the one configured for the resolved target or has the wrong host kind. */
export function assertUrlMatchesTarget(target: Target, url: string, env: Env): void {
  const expected = env[target === "prod" ? PROD_URL_VAR : LOCAL_URL_VAR] ?? "";
  assert(expected !== "", `${target === "prod" ? PROD_URL_VAR : LOCAL_URL_VAR} is not set`);
  assert(url === expected, `the ${target} target must use its own owner_admin connection string`);
  assertHostKind(target, url);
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

/** The resolved target, or invalid when the file or the environment cannot be resolved. */
export function currentTarget(
  env: Env = process.env,
  file: string = targetFilePath(env),
): CurrentTarget {
  try {
    return resolveTarget(env, file).target;
  } catch {
    return "invalid";
  }
}
