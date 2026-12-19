import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  connectionEnv,
  type Deps,
  execute,
  parseArgs,
  type Run,
  resolveUrl,
  stamp,
  UsageError,
} from "./db.ts";

type Call = { cmd: string; args: string[]; env: Record<string, string>; input?: string };

function harness(env: Deps["env"], reply: (call: Call) => number = () => 0) {
  const root = mkdtempSync(join(tmpdir(), "db-test-"));
  const calls: Call[] = [];
  const run: Run = (cmd, args, opts) => {
    const call = { cmd, args, env: opts.env, input: opts.input };
    calls.push(call);
    const status = reply(call);
    if (cmd === "pg_dump" && status === 0) {
      writeFileSync(args[args.indexOf("--file") + 1] ?? "", "-- dump\n");
    }
    return { status, stdout: "", stderr: status === 0 ? "" : "boom: could not connect" };
  };
  const logs: string[] = [];
  const deps: Deps = {
    run,
    env,
    now: () => new Date("2026-12-19T05:30:07.123Z"),
    root,
    log: (l) => logs.push(l),
  };
  return { deps, calls, logs, root };
}

const LOCAL = { DATABASE_URL_LOCAL: "postgres://postgres:pw@db:5432/postgres" };
const PROD = {
  ...LOCAL,
  PROD_DATABASE_URL: "postgres://u:p@aws-0.pooler.supabase.com:5432/postgres",
};

describe("parseArgs", () => {
  test("accepts each verb", () => {
    expect(parseArgs(["up"])).toEqual({ kind: "up" });
    expect(parseArgs(["migrate", "--target", "local"])).toEqual({
      kind: "migrate",
      target: "local",
      dir: "packages/db/migrations",
    });
    expect(parseArgs(["migrate", "--target=prod", "--dir", "x"])).toEqual({
      kind: "migrate",
      target: "prod",
      dir: "x",
    });
    expect(parseArgs(["backup", "--target", "prod"])).toEqual({ kind: "backup", target: "prod" });
    expect(parseArgs(["restore", "--from", "f.sql", "--replace"])).toEqual({
      kind: "restore",
      from: "f.sql",
      database: null,
      replace: true,
    });
  });

  test("rejects bad input", () => {
    expect(() => parseArgs([])).toThrow(UsageError);
    expect(() => parseArgs(["nope"])).toThrow(UsageError);
    expect(() => parseArgs(["migrate"])).toThrow(/--target/);
    expect(() => parseArgs(["migrate", "--target", "staging"])).toThrow(/--target/);
    expect(() => parseArgs(["migrate", "--target"])).toThrow(/needs a value/);
    expect(() => parseArgs(["backup", "--target", "local", "--target", "prod"])).toThrow(/twice/);
    expect(() => parseArgs(["backup", "--target", "local", "--x"])).toThrow(/unknown/);
    expect(() => parseArgs(["restore"])).toThrow(/--from/);
    expect(() => parseArgs(["restore", "--from", "f", "--database", "Bad-Name"])).toThrow(
      /database/,
    );
    expect(() => parseArgs(["up", "--target", "local"])).toThrow(/unknown/);
  });

  test("restore refuses prod", () => {
    expect(() => parseArgs(["restore", "--from", "f.sql", "--target", "prod"])).toThrow(
      /only runs against the local/,
    );
  });
});

describe("connection handling", () => {
  test("splits the url into libpq variables without argv exposure", () => {
    const env = connectionEnv("postgres://us%40r:p%2Fw@host.example:6543/app?sslmode=require");
    expect(env).toMatchObject({
      PGHOST: "host.example",
      PGPORT: "6543",
      PGUSER: "us@r",
      PGPASSWORD: "p/w",
      PGDATABASE: "app",
      PGSSLMODE: "require",
    });
  });

  test("rejects non postgres urls", () => {
    expect(() => connectionEnv("http://x")).toThrow(UsageError);
    expect(() => connectionEnv("not a url")).toThrow(UsageError);
  });

  test("local target must be a local host", () => {
    expect(() =>
      resolveUrl("local", { DATABASE_URL_LOCAL: "postgres://u:p@prod.example/db" }),
    ).toThrow(/local host/);
    expect(resolveUrl("local", { DB_PASSWORD: "a b" })).toBe(
      "postgres://postgres:a%20b@db:5432/postgres",
    );
    expect(() => resolveUrl("local", {})).toThrow(UsageError);
  });

  test("prod target needs a remote PROD_DATABASE_URL", () => {
    expect(() => resolveUrl("prod", LOCAL)).toThrow(/PROD_DATABASE_URL is not set/);
    expect(() =>
      resolveUrl("prod", { PROD_DATABASE_URL: "postgres://u:p@db:5432/postgres" }),
    ).toThrow(/local host/);
    expect(() =>
      resolveUrl("prod", { PROD_DATABASE_URL: "postgres://u:p@localhost:5432/postgres" }),
    ).toThrow(/local host/);
  });

  test("stamp is a UTC compact time", () => {
    expect(stamp(new Date("2026-12-19T05:30:07.123Z"))).toBe("20261219T053007Z");
  });
});

describe("prod refusal paths", () => {
  test("migrate prod without PROD_DATABASE_URL runs nothing", () => {
    const h = harness(LOCAL);
    expect(() => execute(parseArgs(["migrate", "--target", "prod", "--dir", "m"]), h.deps)).toThrow(
      /PROD_DATABASE_URL/,
    );
    expect(h.calls).toEqual([]);
    rmSync(h.root, { recursive: true, force: true });
  });

  test("migrate prod backs up first and aborts when the backup fails", () => {
    const h = harness(PROD, (c) => (c.cmd === "pg_dump" ? 1 : 0));
    const dir = join(h.root, "m");
    mkdirSync(dir);
    writeFileSync(join(dir, "0001_a.sql"), "select 1;");
    expect(() => execute(parseArgs(["migrate", "--target", "prod", "--dir", "m"]), h.deps)).toThrow(
      /backup failed/,
    );
    expect(h.calls.map((c) => c.cmd)).toEqual(["pg_dump"]);
    expect(readdirSync(join(h.root, "backups"))).toEqual([]);
    rmSync(h.root, { recursive: true, force: true });
  });

  test("migrate prod runs pg_dump before any psql and keeps the backup", () => {
    const h = harness(PROD);
    const dir = join(h.root, "m");
    mkdirSync(dir);
    writeFileSync(join(dir, "0001_a.sql"), "select 1;");
    execute(parseArgs(["migrate", "--target", "prod", "--dir", "m"]), h.deps);
    expect(h.calls[0]?.cmd).toBe("pg_dump");
    expect(h.calls[0]?.env.PGHOST).toBe("aws-0.pooler.supabase.com");
    expect(h.calls.slice(1).every((c) => c.cmd === "psql")).toBe(true);
    expect(readdirSync(join(h.root, "backups"))).toEqual(["prod-20261219T053007Z.sql"]);
    rmSync(h.root, { recursive: true, force: true });
  });

  test("restore never targets prod even when PROD_DATABASE_URL is set", () => {
    const h = harness(PROD);
    const file = join(h.root, "x.sql");
    writeFileSync(file, "select 1;");
    execute(parseArgs(["restore", "--from", file]), h.deps);
    const hosts = new Set(h.calls.map((c) => c.env.PGHOST));
    expect([...hosts]).toEqual(["db"]);
    rmSync(h.root, { recursive: true, force: true });
  });

  test("restore with DATABASE_URL_LOCAL pointing at prod is refused", () => {
    const h = harness({ DATABASE_URL_LOCAL: PROD.PROD_DATABASE_URL });
    const file = join(h.root, "x.sql");
    writeFileSync(file, "select 1;");
    expect(() => execute(parseArgs(["restore", "--from", file]), h.deps)).toThrow(/local host/);
    expect(h.calls).toEqual([]);
    rmSync(h.root, { recursive: true, force: true });
  });
});

describe("migrate planning", () => {
  test("rejects badly named migration files before touching the database", () => {
    const h = harness(LOCAL);
    const dir = join(h.root, "m");
    mkdirSync(dir);
    writeFileSync(join(dir, "init.sql"), "select 1;");
    expect(() =>
      execute(parseArgs(["migrate", "--target", "local", "--dir", "m"]), h.deps),
    ).toThrow(/migration name/);
    expect(h.calls).toEqual([]);
    rmSync(h.root, { recursive: true, force: true });
  });

  test("refuses a migration whose checksum changed after apply", () => {
    const h = harness(LOCAL);
    h.deps.run = (_cmd, args) => ({
      status: 0,
      stdout: args.includes("-At") ? "0001_a.sql|deadbeef\n" : "",
      stderr: "",
    });
    const dir = join(h.root, "m");
    mkdirSync(dir);
    writeFileSync(join(dir, "0001_a.sql"), "select 1;");
    expect(() =>
      execute(parseArgs(["migrate", "--target", "local", "--dir", "m"]), h.deps),
    ).toThrow(/changed after/);
    rmSync(h.root, { recursive: true, force: true });
  });

  test("applies each pending file in one transaction with its ledger row", () => {
    const h = harness(LOCAL);
    const dir = join(h.root, "m");
    mkdirSync(dir);
    writeFileSync(join(dir, "0002_b.sql"), "select 2;");
    writeFileSync(join(dir, "0001_a.sql"), "select 1;");
    execute(parseArgs(["migrate", "--target", "local", "--dir", "m"]), h.deps);
    const applies = h.calls.filter((c) => c.args.includes("--single-transaction"));
    expect(applies.length).toBe(2);
    expect(applies[0]?.input).toContain("select 1;");
    expect(applies[0]?.input).toContain("INSERT INTO schema_migrations");
    expect(applies[1]?.input).toContain("select 2;");
    expect(h.logs).toEqual(["applied 0001_a.sql", "applied 0002_b.sql"]);
    rmSync(h.root, { recursive: true, force: true });
  });
});

describe("role passwords", () => {
  const PASSWORDS = {
    WEB_READER_PASSWORD: "a".repeat(32),
    INDEXER_PASSWORD: "b".repeat(32),
    OWNER_ADMIN_PASSWORD: "c".repeat(32),
  };

  test("sets each given password over stdin, never in argv", () => {
    const h = harness({ ...LOCAL, ...PASSWORDS });
    const dir = join(h.root, "m");
    mkdirSync(dir);
    writeFileSync(join(dir, "0001_a.sql"), "select 1;");
    execute(parseArgs(["migrate", "--target", "local", "--dir", "m"]), h.deps);
    const last = h.calls.at(-1);
    expect(last?.input).toContain(`ALTER ROLE web_reader PASSWORD '${"a".repeat(32)}'`);
    expect(last?.input).toContain(`ALTER ROLE indexer PASSWORD '${"b".repeat(32)}'`);
    expect(last?.input).toContain(`ALTER ROLE owner_admin PASSWORD '${"c".repeat(32)}'`);
    expect(JSON.stringify(h.calls.map((c) => c.args))).not.toContain("aaaa");
    expect(JSON.stringify(h.logs)).not.toContain("aaaa");
    rmSync(h.root, { recursive: true, force: true });
  });

  test("an unsafe password stops the run before any database call", () => {
    const h = harness({ ...LOCAL, WEB_READER_PASSWORD: "x'; DROP ROLE postgres; --" });
    const dir = join(h.root, "m");
    mkdirSync(dir);
    writeFileSync(join(dir, "0001_a.sql"), "select 1;");
    expect(() =>
      execute(parseArgs(["migrate", "--target", "local", "--dir", "m"]), h.deps),
    ).toThrow(/WEB_READER_PASSWORD/);
    expect(h.calls).toEqual([]);
    rmSync(h.root, { recursive: true, force: true });
  });

  test("no password variables means no password statement", () => {
    const h = harness(LOCAL);
    const dir = join(h.root, "m");
    mkdirSync(dir);
    writeFileSync(join(dir, "0001_a.sql"), "select 1;");
    execute(parseArgs(["migrate", "--target", "local", "--dir", "m"]), h.deps);
    expect(h.calls.some((c) => c.input?.includes("ALTER ROLE"))).toBe(false);
    rmSync(h.root, { recursive: true, force: true });
  });
});
