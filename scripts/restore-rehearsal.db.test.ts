import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "../packages/db/src/client";
import { backup, connectionEnv, type Deps, realRun, restore } from "./db";
import { fillEveryTable } from "./fill-every-table";
import { noLocalDatabase } from "./live-seed";
import { createScratchDatabase, type Scratch } from "./scratch-db";

const skipReason = await noLocalDatabase();
if (skipReason !== "" && process.env.REQUIRE_DB === "1") {
  throw new Error(`restore-rehearsal.db.test.ts: ${skipReason}`);
}

const suffix = randomBytes(6).toString("hex");
const restored = `rehearsal_to_${suffix}`;

type State = Record<string, string[]>;

async function stateOf(url: string): Promise<State> {
  const connection = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: url });
  const { sql } = connection;
  const lines = async (query: string) =>
    (await sql.unsafe(query)).map((row) => Object.values(row).join(" "));
  try {
    const tables = await lines(
      `select tablename from pg_tables where schemaname = 'public' order by 1`,
    );
    const rows: string[] = [];
    for (const table of tables) {
      rows.push(
        ...(await lines(`select '${table}', count(*),
          md5(coalesce(string_agg(t::text, E'\\n' order by t::text collate "C"), ''))
          from public."${table}" t`)),
      );
    }
    return {
      rows,
      sequences: await lines(`select sequencename, last_value from pg_sequences
        where schemaname = 'public' order by 1`),
      relations: await lines(`select c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity,
        (select string_agg(a::text, ',' order by a::text)
          from unnest(coalesce(c.relacl,
            acldefault(case c.relkind when 'S' then 's'::"char" else 'r'::"char" end, c.relowner))) a)
        from pg_class c where c.relnamespace = 'public'::regnamespace
        and c.relkind in ('r', 'v', 'S') order by 1`),
      policies: await lines(`select tablename, policyname, cmd, roles::text, qual, with_check
        from pg_policies where schemaname = 'public' order by 1, 2`),
      functions: await lines(`select p.oid::regprocedure::text, md5(pg_get_functiondef(p.oid)),
        coalesce((select string_agg(a::text, ',' order by a::text) from unnest(p.proacl) a), '')
        from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1`),
      rights: await lines(`select r.rolname,
        has_schema_privilege(r.rolname, 'public', 'USAGE') as usage,
        has_schema_privilege(r.rolname, 'public', 'CREATE') as creates,
        has_schema_privilege(r.rolname, 'extensions', 'USAGE') as extensions,
        has_database_privilege(r.rolname, current_database(), 'CONNECT') as connects,
        has_database_privilege(r.rolname, current_database(), 'TEMPORARY') as temporary
        from pg_roles r where r.rolname in ('web_reader', 'indexer', 'owner_admin') order by 1`),
    };
  } finally {
    await connection.close();
  }
}

describe.skipIf(skipReason !== "")("a backup restored into another database", () => {
  let source: Scratch;
  let root: string;
  let before: State;
  let after: State;
  let mode = 0;

  beforeAll(async () => {
    source = createScratchDatabase(`rehearsal_from_${suffix}`);
    await fillEveryTable(source);
    root = mkdtempSync(join(tmpdir(), "rehearsal-"));
    const deps: Deps = {
      run: realRun,
      env: { DATABASE_URL_LOCAL: source.urlFor() },
      dotenv: () => ({}),
      now: () => new Date(),
      root,
      log: () => {},
    };
    const file = backup(deps, "local");
    mode = statSync(file).mode & 0o777;
    restore(deps, file, restored, false);
    const url = new URL(source.urlFor());
    url.pathname = `/${restored}`;
    before = await stateOf(source.urlFor());
    after = await stateOf(url.toString());
  }, 120_000);

  afterAll(() => {
    source?.drop();
    realRun("dropdb", ["--if-exists", "--force", restored], {
      env: connectionEnv(process.env.DATABASE_URL_LOCAL ?? "", "postgres"),
    });
    if (root) rmSync(root, { recursive: true, force: true });
  });

  test("the file is readable by its owner only", () => {
    expect(mode).toBe(0o600);
  });

  test("every table of the source had rows to compare", () => {
    expect(before.rows?.filter((line) => line.split(" ")[1] === "0")).toEqual([]);
    expect(before.rows?.length).toBeGreaterThan(25);
  });

  for (const part of ["rows", "sequences", "relations", "policies", "functions", "rights"]) {
    test(`${part} are the same in the restored database`, () => {
      expect(after[part]).toEqual(before[part] as string[]);
    });
  }
});
