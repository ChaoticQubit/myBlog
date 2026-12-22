import assert from "node:assert/strict";
import { type Connection, connect } from "@myblog/db/client";
import { assertHostKind, type Env } from "./target.ts";

export type Database = <T>(use: (connection: Connection) => Promise<T>) => Promise<T>;

/**
 * The one place the admin's owner_admin connection string comes from.
 * It is read on every use, so a replaced value takes effect without a restart.
 */
export function connectionString(env: Env = process.env): string {
  return env.DATABASE_URL_OWNER_ADMIN ?? "";
}

function open(url: string): Connection {
  assert(url !== "", "the admin connection string is not set");
  assertHostKind("local", url);
  return connect("owner_admin", { ...process.env, DATABASE_URL_OWNER_ADMIN: url });
}

function release(connection: Connection): void {
  connection.close().catch(() => console.error("closing an admin database pool failed"));
}

/**
 * One pool for the current connection string, opened on first use and reused.
 * When the string changes, the old pool ends only after every use still running on it is done.
 * The connection passed to `use` must not be kept after `use` returns.
 */
export function createDatabase(source: () => string = connectionString): Database {
  let held: { url: string; connection: Connection } | null = null;
  return async (use) => {
    const url = source();
    if (held?.url !== url) {
      const previous = held;
      held = { url, connection: open(url) };
      if (previous) release(previous.connection);
    }
    const lease = open(url);
    try {
      return await use(lease);
    } finally {
      release(lease);
    }
  };
}

export const withDatabase: Database = createDatabase();
