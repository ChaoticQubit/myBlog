import assert from "node:assert/strict";
import { join } from "node:path";
import { projectRows } from "../fixtures/projects";
import { closeAll, connect } from "../packages/db/src/client";
import { EMBED_DIMENSIONS } from "../packages/search/src/embed";
import { connectionEnv, migrate, realRun } from "./db";
import { runReindex } from "./reindex";

export const SEARCH_E2E_DATABASE = "search_e2e";

const root = join(import.meta.dir, "..");

function need(name: string): string {
  const value = process.env[name] ?? "";
  assert.notEqual(value, "", `${name} is not set; run this in the dev container with the stack up`);
  return value;
}

function urlFor(user: string, password: string): string {
  const url = new URL(need("DATABASE_URL_LOCAL"));
  url.username = user;
  url.password = password;
  url.pathname = `/${SEARCH_E2E_DATABASE}`;
  return url.toString();
}

function psql(statement: string): void {
  const result = realRun("psql", ["-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", statement], {
    env: connectionEnv(need("DATABASE_URL_LOCAL"), "postgres"),
  });
  assert.equal(result.status, 0, result.stderr);
}

/**
 * Builds the database the search e2e reads: a fresh copy of the schema, the fixture projects
 * and an index of the fixture content. Vectors are a fixed fake, since the e2e runs without
 * the embed function and so answers in keyword mode.
 */
export async function seedSearchE2E(): Promise<void> {
  const passwords = {
    WEB_READER_PASSWORD: need("WEB_READER_PASSWORD"),
    INDEXER_PASSWORD: need("INDEXER_PASSWORD"),
    OWNER_ADMIN_PASSWORD: need("OWNER_ADMIN_PASSWORD"),
  };
  psql(`drop database if exists ${SEARCH_E2E_DATABASE} with (force)`);
  psql(`create database ${SEARCH_E2E_DATABASE}`);
  const admin = new URL(need("DATABASE_URL_LOCAL"));
  migrate(
    {
      run: realRun,
      env: {
        DATABASE_URL_LOCAL: urlFor(
          decodeURIComponent(admin.username),
          decodeURIComponent(admin.password),
        ),
        ...passwords,
      },
      dotenv: () => ({}),
      now: () => new Date(),
      root,
      log: () => {},
    },
    "local",
    "packages/db/migrations",
  );
  const owner = connect("owner_admin", {
    DATABASE_URL_OWNER_ADMIN: urlFor("owner_admin", passwords.OWNER_ADMIN_PASSWORD),
  });
  for (const row of projectRows) {
    if (row.hidden || row.withdrawn || row.observedVisibility !== "public") continue;
    const title = row.titleOverride ?? row.repositoryName ?? row.slug;
    await owner.sql`insert into projects (slug, title_override, summary_override, description, hidden)
      values (${row.slug}, ${title}, ${row.summary}, ${row.description}, false)`;
  }
  process.env.MYBLOG_CONTENT = "fixtures";
  const result = await runReindex(
    {
      target: "local",
      indexerUrl: urlFor("indexer", passwords.INDEXER_PASSWORD),
      readerUrl: urlFor("web_reader", passwords.WEB_READER_PASSWORD),
      embedUrl: "",
      embedSecret: "",
      rootCert: "",
    },
    {
      root,
      embed: async (texts) => texts.map(() => new Array<number>(EMBED_DIMENSIONS).fill(0.05)),
    },
  );
  assert.ok(result.passages > 0, "the fixture index has passages");
  await closeAll();
}

if (import.meta.main) {
  await seedSearchE2E();
}
