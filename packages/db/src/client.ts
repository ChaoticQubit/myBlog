import assert from "node:assert/strict";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.ts";
import { decideSslMode } from "./tls.ts";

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

const MAX_CONNECTIONS: Record<Role, number> = { web_reader: 10, indexer: 4, owner_admin: 5 };

const pools = new Map<string, Connection>();

/**
 * Opens the pool for one role from its DATABASE_URL_* variable and returns it again on later calls.
 * Statements are never prepared, so the pool works behind a transaction pooler.
 */
export function connect(role: Role, env: Env = process.env): Connection {
  const name = ROLE_ENV[role];
  const url = env[name] ?? "";
  assert(url !== "", `${name} is not set`);
  const key = `${role}\n${url}`;
  const cached = pools.get(key);
  if (cached) return cached;
  const parsed = new URL(url);
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const sslmode = decideSslMode(host, parsed.searchParams.get("sslmode"));
  const client = postgres(url, {
    host,
    ...(sslmode === null ? {} : { ssl: sslmode as postgres.Options<Record<string, never>>["ssl"] }),
    prepare: false,
    max: MAX_CONNECTIONS[role],
    idle_timeout: 20,
    connect_timeout: 10,
    onnotice: () => {},
  });
  const connection: Connection = {
    role,
    db: drizzle(client, { schema }),
    sql: client,
    close: async () => {
      pools.delete(key);
      await client.end({ timeout: 5 });
    },
  };
  pools.set(key, connection);
  return connection;
}

export async function assertRole(connection: Connection): Promise<void> {
  const rows = await connection.sql<{ current_user: string }[]>`select current_user`;
  const actual = rows[0]?.current_user.split(".")[0];
  assert.equal(actual, connection.role, `${ROLE_ENV[connection.role]} connects as ${actual}`);
}

export async function closeAll(): Promise<void> {
  await Promise.all([...pools.values()].map((c) => c.close()));
}
