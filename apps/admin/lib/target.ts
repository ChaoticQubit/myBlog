import assert from "node:assert/strict";
import { join } from "node:path";
import { type Connection, connect } from "@myblog/db/client";
import { parseAddress, readHostedSecrets, roleUrl } from "@myblog/db/hosted";
import { ROOT_FILE, readState } from "@myblog/db/hosted-state";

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

export type Hosted = { readonly url: string; readonly rootCert: string };

/**
 * The hosted database the owner switched to, or null for this computer's. Only a process told
 * MYBLOG_HOSTED_DIR ever gets one. It trips, so nothing is written anywhere, while a switch is
 * running or when the saved files do not say clearly which database is meant.
 */
export function hostedInUse(env: Env = process.env): Hosted | null {
  const dir = env.MYBLOG_HOSTED_DIR ?? "";
  if (dir === "") return null;
  const state = readState(dir);
  if (!state) return null;
  assert(
    !(state.job?.verb === "switch" && state.job.state === "running"),
    "the dashboard is switching databases",
  );
  if (state.use === "local") return null;
  const secrets = readHostedSecrets(join(dir, "..", "connections.json"));
  const read = secrets && parseAddress(secrets.address);
  assert(secrets && read?.ok, "the dashboard is online but no database address is saved");
  assert(read.address.ref === state.ref, "the saved address is for another project");
  return {
    url: roleUrl(read.address, "owner_admin", secrets.ownerAdmin),
    rootCert: join(dir, ROOT_FILE),
  };
}

/**
 * Trips unless the connection string names a local host and does not override it, or is exactly
 * the address of the hosted database in use. No other remote address is ever accepted.
 */
export function assertHostKind(url: string, env: Env = process.env): void {
  if (hostedInUse(env)?.url === url) return;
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

/** Trips unless the target and the URL are the ones in force now, so no stale one writes. */
export function assertUrlMatchesTarget(target: Target, url: string, env: Env): void {
  const hosted = hostedInUse(env);
  if (target === "prod") {
    assert(hosted !== null, "the admin writes only to the local working copy");
    assert(url === hosted.url, "the admin must use the saved database's own address");
    return;
  }
  assert(hosted === null, "the dashboard now uses the online database");
  const expected = env[LOCAL_URL_VAR] ?? "";
  assert(expected !== "", `${LOCAL_URL_VAR} is not set`);
  assert(url === expected, "the admin must use its own owner_admin connection string");
  assertHostKind(url, env);
}

/**
 * The single place that turns the environment into the connection every write uses. Only the
 * owner's saved switch, read by a process told where it is, points it away from this computer.
 */
export function resolveTarget(env: Env = process.env): Resolved {
  const hosted = hostedInUse(env);
  if (hosted) return { target: "prod", url: hosted.url };
  const url = env[LOCAL_URL_VAR] ?? "";
  assertUrlMatchesTarget("local", url, env);
  return { target: "local", url };
}

/** Opens the owner_admin pool for the resolved target; the connection is lazy. */
export function connectResolved(resolved: Resolved, env: Env = process.env): Connection {
  assertUrlMatchesTarget(resolved.target, resolved.url, env);
  return openOwner(resolved.url, env);
}

/** The owner_admin pool for an address already checked, with the hosted root when it is hosted. */
export function openOwner(url: string, env: Env = process.env): Connection {
  const hosted = hostedInUse(env);
  const root = hosted?.url === url ? { PGSSLROOTCERT: hosted.rootCert } : {};
  return connect("owner_admin", { ...env, ...root, [LOCAL_URL_VAR]: url });
}

/** The resolved target, or invalid when the environment cannot be resolved. */
export function currentTarget(env: Env = process.env): CurrentTarget {
  try {
    return resolveTarget(env).target;
  } catch {
    return "invalid";
  }
}
