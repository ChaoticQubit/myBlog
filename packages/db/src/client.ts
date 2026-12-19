import assert from "node:assert/strict";
import { isIP } from "node:net";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.ts";
import {
  decideSslMode,
  forbiddenParameter,
  misencodedPassword,
  resolveTrust,
  type Trust,
} from "./tls.ts";

export const ROLES = ["web_reader", "indexer", "owner_admin"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_ENV: Record<Role, string> = {
  web_reader: "DATABASE_URL_WEB_READER",
  indexer: "DATABASE_URL_INDEXER",
  owner_admin: "DATABASE_URL_OWNER_ADMIN",
};

export type Db = PostgresJsDatabase<typeof schema>;
export type Connection = { role: Role; db: Db; sql: postgres.Sql; close: () => Promise<void> };
export type Env = Record<string, string | undefined>;

type Ssl = postgres.Options<Record<string, never>>["ssl"];

export class DatabaseUrlError extends Error {}

const MAX_CONNECTIONS: Record<Role, number> = { web_reader: 10, indexer: 4, owner_admin: 5 };

const pools = new Map<string, Connection>();
const leases = new Map<string, number>();

function parseDatabaseUrl(name: string, url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new DatabaseUrlError(`${name} is not a valid URL`);
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new DatabaseUrlError(`${name} must start with postgres:// or postgresql://`);
  }
  if (misencodedPassword(url, parsed)) {
    throw new DatabaseUrlError(`${name} is not a valid URL; percent-encode the password`);
  }
  if (parsed.hostname === "") throw new DatabaseUrlError(`${name} has no host`);
  const forbidden = forbiddenParameter(parsed.searchParams);
  if (forbidden !== null) {
    throw new DatabaseUrlError(
      `${name} must not carry the "${forbidden}" parameter; set it in the environment or the url authority`,
    );
  }
  if (parsed.port !== "" && Number(parsed.port) === 0) {
    throw new DatabaseUrlError(`${name} has port 0`);
  }
  return parsed;
}

function sslFor(host: string, parsed: URL, trust: Trust): Ssl {
  const mode = decideSslMode(host, parsed.searchParams.get("sslmode"), trust.kind === "file");
  if (mode === null) return undefined;
  if (mode !== "verify-full" && mode !== "verify-ca") return mode as Ssl;
  return {
    rejectUnauthorized: true,
    ...(isIP(host) === 0 ? { servername: host } : {}),
    ...(trust.kind === "file" ? { ca: trust.bytes } : {}),
  };
}

function safeCause(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : "invalid option";
}

/**
 * Opens the pool for one role from its DATABASE_URL_* variable and returns it again on later calls;
 * each call is a lease, and the pool ends when the last lease closes.
 * Statements are never prepared, so the pool works behind a transaction pooler. The port in the
 * url is always used, and no error raised here carries the url or its credentials.
 */
export function connect(role: Role, env: Env = process.env): Connection {
  const name = ROLE_ENV[role];
  const url = env[name] ?? "";
  assert(url !== "", `${name} is not set`);
  const parsed = parseDatabaseUrl(name, url);
  const trust = resolveTrust(env.PGSSLROOTCERT);
  const key = `${role}\n${trust.id}\n${url}`;
  const cached = pools.get(key);
  if (cached) {
    leases.set(key, (leases.get(key) ?? 0) + 1);
    return cached;
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const port = parsed.port === "" ? 5432 : Number(parsed.port);
  assert(Number.isInteger(port) && port > 0 && port < 65536, "the database port is out of range");
  const ssl = sslFor(host, parsed, trust);
  let client: postgres.Sql;
  try {
    client = postgres(url, {
      host,
      port,
      ...(ssl === undefined ? {} : { ssl }),
      prepare: false,
      max: MAX_CONNECTIONS[role],
      idle_timeout: 20,
      connect_timeout: 10,
      onnotice: () => {},
    });
  } catch (error) {
    throw new DatabaseUrlError(`${name} could not be used for host ${host} (${safeCause(error)})`);
  }
  const connection: Connection = {
    role,
    db: drizzle(client, { schema }),
    sql: client,
    close: async () => {
      const held = leases.get(key) ?? 0;
      assert(held > 0, "a connection was closed more often than it was opened");
      if (held > 1) {
        leases.set(key, held - 1);
        return;
      }
      leases.delete(key);
      pools.delete(key);
      await client.end({ timeout: 5 });
    },
  };
  pools.set(key, connection);
  leases.set(key, 1);
  return connection;
}

export async function assertRole(connection: Connection): Promise<void> {
  const rows = await connection.sql<{ current_user: string }[]>`select current_user`;
  const actual = rows[0]?.current_user.split(".")[0];
  assert.equal(actual, connection.role, `${ROLE_ENV[connection.role]} connects as ${actual}`);
}

/** Ends every pool at once, whatever number of callers still hold it. */
export async function closeAll(): Promise<void> {
  const open = [...pools.values()];
  for (const key of pools.keys()) leases.set(key, 1);
  await Promise.all(open.map((c) => c.close()));
}
