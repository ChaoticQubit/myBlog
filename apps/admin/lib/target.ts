import assert from "node:assert/strict";
import { type Connection, connect } from "@myblog/db/client";

export type Target = "local" | "prod";
export type Env = Record<string, string | undefined>;
export type Resolved = { target: Target; url: string };

const LOCAL_URL_VAR = "DATABASE_URL_OWNER_ADMIN";
const LOCAL_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "db", "[::1]"]);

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

/**
 * Trips unless the connection string names a local host and does not override it.
 * The admin edits the local working copy only, so a remote host is never accepted.
 */
export function assertHostKind(url: string): void {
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
  assert(LOCAL_HOSTS.has(parsed.hostname), "the admin must point at a local host");
}

/** Trips when the target is not local or the URL is not the configured local one. */
export function assertUrlMatchesTarget(target: Target, url: string, env: Env): void {
  assert(target === "local", "the admin writes only to the local working copy");
  const expected = env[LOCAL_URL_VAR] ?? "";
  assert(expected !== "", `${LOCAL_URL_VAR} is not set`);
  assert(url === expected, "the admin must use its own owner_admin connection string");
  assertHostKind(url);
}

/**
 * The single place that turns the environment into the connection every write uses.
 * No file and no other variable can point it elsewhere.
 */
export function resolveTarget(env: Env = process.env): Resolved {
  const url = env[LOCAL_URL_VAR] ?? "";
  assertUrlMatchesTarget("local", url, env);
  return { target: "local", url };
}

/** Opens the owner_admin pool for the resolved target; the connection is lazy. */
export function connectResolved(resolved: Resolved, env: Env = process.env): Connection {
  assertUrlMatchesTarget(resolved.target, resolved.url, env);
  return connect("owner_admin", { ...env, [LOCAL_URL_VAR]: resolved.url });
}

/** The resolved target, or invalid when the environment cannot be resolved. */
export function currentTarget(env: Env = process.env): CurrentTarget {
  try {
    return resolveTarget(env).target;
  } catch {
    return "invalid";
  }
}
