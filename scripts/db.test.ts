import { describe, expect, test } from "bun:test";
import { createHash, createHmac, pbkdf2Sync } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  connectionEnv,
  type Deps,
  execute,
  parseArgs,
  parseDotenv,
  ROLE_LIMITS,
  type Run,
  readDotenvFile,
  resolveUrl,
  scramVerifier,
  stamp,
  UsageError,
} from "./db.ts";

type Call = { cmd: string; args: string[]; env: Record<string, string>; input?: string };

function harness(
  env: Deps["env"],
  reply: (call: Call) => number = () => 0,
  dotenv: Record<string, string> = {},
) {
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
    dotenv: () => dotenv,
    now: () => new Date("2026-12-19T05:30:07.123Z"),
    root,
    log: (l) => logs.push(l),
  };
  return { deps, calls, logs, root };
}

const LOCAL = { DATABASE_URL_LOCAL: "postgres://postgres:pw@db:5432/postgres" };
const PROD_URL = "postgres://u:p@aws-0.pooler.supabase.com:5432/postgres";
const PROD_ENV = { PROD_DATABASE_URL: PROD_URL };

describe("parseArgs", () => {
  test("accepts each verb", () => {
    expect(parseArgs(["up"])).toEqual({ kind: "up" });
    expect(parseArgs(["migrate", "--target", "local"])).toEqual({
      kind: "migrate",
      target: "local",
      dir: "packages/db/migrations",
      setPasswords: false,
    });
    expect(parseArgs(["migrate", "--target=prod", "--dir", "x"])).toEqual({
      kind: "migrate",
      target: "prod",
      dir: "x",
      setPasswords: false,
    });
    expect(parseArgs(["migrate", "--target", "prod", "--set-passwords"])).toMatchObject({
      target: "prod",
      setPasswords: true,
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
    expect(() => parseArgs(["backup", "--target", "prod", "--set-passwords"])).toThrow(/unknown/);
  });

  test("restore refuses prod", () => {
    expect(() => parseArgs(["restore", "--from", "f.sql", "--target", "prod"])).toThrow(
      /only runs against the local/,
    );
  });
});

describe("connection handling", () => {
  test("splits the url into libpq variables without argv exposure", () => {
    const env = connectionEnv("postgres://us%40r:p%2Fw@host.example:6543/app?sslmode=verify-full");
    expect(env).toMatchObject({
      PGHOST: "host.example",
      PGPORT: "6543",
      PGUSER: "us@r",
      PGPASSWORD: "p/w",
      PGDATABASE: "app",
      PGSSLMODE: "verify-full",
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
    const file = (PROD_DATABASE_URL: string) => () => ({ PROD_DATABASE_URL });
    expect(() => resolveUrl("prod", LOCAL, () => ({}))).toThrow(/PROD_DATABASE_URL is not set/);
    expect(() => resolveUrl("prod", LOCAL, file("postgres://u:p@db:5432/postgres"))).toThrow(
      /local host/,
    );
    expect(() => resolveUrl("prod", LOCAL, file("postgres://u:p@localhost:5432/postgres"))).toThrow(
      /local host/,
    );
    expect(resolveUrl("prod", LOCAL, file(PROD_URL))).toBe(PROD_URL);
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
    const h = harness(LOCAL, (c) => (c.cmd === "pg_dump" ? 1 : 0), PROD_ENV);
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
    const h = harness(LOCAL, () => 0, PROD_ENV);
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
    const h = harness(LOCAL, () => 0, PROD_ENV);
    const file = join(h.root, "x.sql");
    writeFileSync(file, "select 1;");
    execute(parseArgs(["restore", "--from", file]), h.deps);
    const hosts = new Set(h.calls.map((c) => c.env.PGHOST));
    expect([...hosts]).toEqual(["db"]);
    rmSync(h.root, { recursive: true, force: true });
  });

  test("restore with DATABASE_URL_LOCAL pointing at prod is refused", () => {
    const h = harness({ DATABASE_URL_LOCAL: PROD_URL });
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
    const applies = h.calls.filter((c) => c.input?.includes("INSERT INTO schema_migrations"));
    expect(applies.length).toBe(2);
    expect(applies[0]?.input).toContain("select 1;");
    expect(applies[0]?.input).toContain("INSERT INTO schema_migrations");
    expect(applies[1]?.input).toContain("select 2;");
    expect(h.logs).toEqual(["applied 0001_a.sql", "applied 0002_b.sql"]);
    rmSync(h.root, { recursive: true, force: true });
  });
});

function migrateHarness(
  env: Deps["env"],
  dotenv: Record<string, string> = {},
  argv: string[] = ["migrate", "--target", "local", "--dir", "m"],
) {
  const h = harness(env, () => 0, dotenv);
  const dir = join(h.root, "m");
  mkdirSync(dir);
  writeFileSync(join(dir, "0001_a.sql"), "select 1;");
  execute(parseArgs(argv), h.deps);
  return h;
}

function passwordCalls(calls: Call[]): Call[] {
  return calls.filter((c) => c.input?.includes("ALTER ROLE") && c.input.includes("PASSWORD"));
}

describe("scram verifier", () => {
  test("matches the SCRAM-SHA-256 verifier format Postgres stores", () => {
    const v = scramVerifier("a".repeat(32));
    expect(v).toMatch(
      /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$/,
    );
  });

  test("is salted and reproducible for one salt", () => {
    const salt = Buffer.from("0123456789abcdef");
    expect(scramVerifier("p".repeat(20), salt)).toBe(scramVerifier("p".repeat(20), salt));
    expect(scramVerifier("p".repeat(20))).not.toBe(scramVerifier("p".repeat(20)));
  });

  test("derives keys the RFC 5802 way", () => {
    const salt = Buffer.from("W22ZaJ0SNY7soEsUEjb6gQ==", "base64");
    const salted = pbkdf2Sync("pencil", salt, 4096, 32, "sha256");
    const stored = createHash("sha256")
      .update(createHmac("sha256", salted).update("Client Key").digest())
      .digest("base64");
    const server = createHmac("sha256", salted).update("Server Key").digest("base64");
    expect(scramVerifier("pencil", salt)).toBe(
      `SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$${stored}:${server}`,
    );
  });
});

describe("role passwords", () => {
  const PASSWORDS = {
    WEB_READER_PASSWORD: "a".repeat(32),
    INDEXER_PASSWORD: "b".repeat(32),
    OWNER_ADMIN_PASSWORD: "c".repeat(32),
  };
  const PROD_PASSWORDS = {
    PROD_DATABASE_URL: PROD_URL,
    PROD_WEB_READER_PASSWORD: "x".repeat(32),
    PROD_INDEXER_PASSWORD: "y".repeat(32),
    PROD_OWNER_ADMIN_PASSWORD: "z".repeat(32),
  };

  test("local sets each password as a verifier, never plaintext, never in argv", () => {
    const h = migrateHarness({ ...LOCAL, ...PASSWORDS });
    const last = h.calls.at(-1);
    for (const role of ["web_reader", "indexer", "owner_admin"]) {
      expect(last?.input).toContain(`ALTER ROLE ${role} PASSWORD 'SCRAM-SHA-256$4096:`);
    }
    const everything = JSON.stringify([h.calls, h.logs]);
    for (const plain of ["a".repeat(32), "b".repeat(32), "c".repeat(32)]) {
      expect(everything).not.toContain(plain);
    }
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
    const h = migrateHarness(LOCAL);
    expect(passwordCalls(h.calls)).toEqual([]);
    rmSync(h.root, { recursive: true, force: true });
  });

  test("prod without --set-passwords runs no ALTER ROLE PASSWORD", () => {
    const h = migrateHarness({ ...LOCAL, ...PASSWORDS }, PROD_PASSWORDS, [
      "migrate",
      "--target",
      "prod",
      "--dir",
      "m",
    ]);
    expect(passwordCalls(h.calls)).toEqual([]);
    expect(h.logs).not.toContain("role passwords set");
    rmSync(h.root, { recursive: true, force: true });
  });

  test("prod --set-passwords uses the PROD_* variables from .env, not the local ones", () => {
    const h = migrateHarness({ ...LOCAL, ...PASSWORDS }, PROD_PASSWORDS, [
      "migrate",
      "--target",
      "prod",
      "--dir",
      "m",
      "--set-passwords",
    ]);
    const calls = passwordCalls(h.calls);
    expect(calls.length).toBe(1);
    const input = calls[0]?.input ?? "";
    for (const role of ["web_reader", "indexer", "owner_admin"]) {
      expect(input).toContain(`ALTER ROLE ${role} PASSWORD 'SCRAM-SHA-256$`);
    }
    expect(JSON.stringify([h.calls.map((c) => c.args), h.logs])).not.toMatch(/x{32}|y{32}|z{32}/);
    expect(input).not.toMatch(/x{32}|y{32}|z{32}|a{32}|b{32}|c{32}/);
    rmSync(h.root, { recursive: true, force: true });
  });

  test("prod --set-passwords with a missing PROD_* variable runs nothing", () => {
    const { PROD_INDEXER_PASSWORD: _omitted, ...partial } = PROD_PASSWORDS;
    const h = harness({ ...LOCAL, ...PASSWORDS }, () => 0, partial);
    const dir = join(h.root, "m");
    mkdirSync(dir);
    writeFileSync(join(dir, "0001_a.sql"), "select 1;");
    const argv = ["migrate", "--target", "prod", "--dir", "m", "--set-passwords"];
    expect(() => execute(parseArgs(argv), h.deps)).toThrow(/PROD_INDEXER_PASSWORD/);
    expect(h.calls).toEqual([]);
    rmSync(h.root, { recursive: true, force: true });
  });
});

describe("role hardening", () => {
  test("every migrate run re-applies attributes, limits and the privilege checks", () => {
    const h = migrateHarness(LOCAL);
    const hardening = h.calls.filter((c) => c.input?.includes("CONNECTION LIMIT"));
    expect(hardening.length).toBe(1);
    expect(h.calls.indexOf(hardening[0] as Call)).toBeGreaterThan(
      h.calls.findIndex((c) => c.input?.includes("INSERT INTO schema_migrations")),
    );
    const sql = hardening[0]?.input ?? "";
    expect(hardening[0]?.args).toContain("--single-transaction");
    expect(sql).toContain("NOCREATEROLE NOINHERIT");
    expect(sql).toContain("IF (SELECT rolcreatedb FROM pg_roles WHERE rolname = r) THEN");
    expect(sql).toContain("IF (SELECT rolreplication FROM pg_roles WHERE rolname = r) THEN");
    expect(sql).toContain("IF (SELECT rolbypassrls FROM pg_roles WHERE rolname = r) THEN");
    expect(sql).not.toContain("NOREPLICATION NOBYPASSRLS");
    expect(sql).toContain("RESET ALL");
    expect(sql).toContain("RAISE EXCEPTION 'an app role has BYPASSRLS'");
    expect(sql).toContain("REVOKE TEMPORARY ON DATABASE");
    expect(sql).toContain("an app role can still create temporary tables");
    expect(sql).toContain("ALTER ROLE web_reader CONNECTION LIMIT 20");
    expect(sql).toContain("ALTER ROLE indexer CONNECTION LIMIT 4");
    rmSync(h.root, { recursive: true, force: true });
  });

  test("prod migrate hardens roles too", () => {
    const h = migrateHarness(LOCAL, PROD_ENV, ["migrate", "--target", "prod", "--dir", "m"]);
    expect(h.calls.some((c) => c.input?.includes("CONNECTION LIMIT"))).toBe(true);
    rmSync(h.root, { recursive: true, force: true });
  });

  test("0001_role_limits.sql carries every limit the migrate step re-applies", () => {
    const file = readFileSync(
      join(import.meta.dir, "../packages/db/migrations/0001_role_limits.sql"),
      "utf8",
    );
    for (const [role, limits] of Object.entries(ROLE_LIMITS)) {
      expect(file).toContain(`ALTER ROLE ${role} CONNECTION LIMIT ${limits.connectionLimit};`);
      expect(file).toContain(`ALTER ROLE ${role} SET temp_file_limit = '${limits.tempFileLimit}';`);
      for (const [key, value] of limits.settings) {
        expect(file).toContain(`ALTER ROLE ${role} SET ${key} = '${value}';`);
      }
    }
    expect(file).toContain("NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT");
    expect(file).toContain("REVOKE TEMPORARY ON DATABASE");
  });
});

describe("prod secrets stay out of the process environment", () => {
  test("prod reads PROD_DATABASE_URL from .env only, never process.env", () => {
    const h = harness({ ...LOCAL, ...PROD_ENV });
    expect(() => execute(parseArgs(["backup", "--target", "prod"]), h.deps)).toThrow(
      /PROD_DATABASE_URL is not set in \.env/,
    );
    expect(h.calls).toEqual([]);
    rmSync(h.root, { recursive: true, force: true });
  });

  test("a local run never opens .env", () => {
    const h = harness(LOCAL);
    h.deps.dotenv = () => {
      throw new Error("dotenv read on a local run");
    };
    const file = join(h.root, "x.sql");
    writeFileSync(file, "select 1;");
    execute(parseArgs(["restore", "--from", file]), h.deps);
    rmSync(h.root, { recursive: true, force: true });
  });

  test("parseDotenv reads KEY=VALUE lines and strips quotes", () => {
    expect(parseDotenv("# c\nA=1\nB=\"two words\"\n\nC='x=y'\nbad\nD=\n")).toEqual({
      A: "1",
      B: "two words",
      C: "x=y",
      D: "",
    });
  });

  test("readDotenvFile returns nothing when there is no .env", () => {
    const root = mkdtempSync(join(tmpdir(), "db-dotenv-"));
    expect(readDotenvFile(root)).toEqual({});
    writeFileSync(join(root, ".env"), "PROD_DATABASE_URL=postgres://u:p@h/db\n");
    expect(readDotenvFile(root)).toEqual({ PROD_DATABASE_URL: "postgres://u:p@h/db" });
    rmSync(root, { recursive: true, force: true });
  });

  test("the compose dev service receives no PROD_ variable", () => {
    const compose = readFileSync(join(import.meta.dir, "../docker-compose.yml"), "utf8");
    const dev = compose.slice(compose.indexOf("  dev:"), compose.indexOf("  admin:"));
    expect(dev).not.toMatch(/PROD_/);
  });
});

describe("prod TLS", () => {
  const url = (query: string) => `postgres://u:p@aws-0.pooler.supabase.com:5432/postgres${query}`;

  test("a prod url without sslmode connects with verify-full and the system CA", () => {
    const env = connectionEnv(url(""), undefined, "");
    expect(env.PGSSLMODE).toBe("verify-full");
    expect(env.PGSSLROOTCERT).toBe("system");
  });

  test("verify-ca is raised to verify-full because libpq refuses it with the system CA", () => {
    const env = connectionEnv(url("?sslmode=verify-ca"), undefined, "");
    expect(env.PGSSLMODE).toBe("verify-full");
    expect(env.PGSSLROOTCERT).toBe("system");
  });

  test("require is refused on a remote host unless a private CA file is supplied", () => {
    expect(() => connectionEnv(url("?sslmode=require"), undefined, "")).toThrow(UsageError);
    const dir = mkdtempSync(join(tmpdir(), "db-ca-"));
    const ca = join(dir, "ca.pem");
    writeFileSync(ca, "ca");
    const env = connectionEnv(url("?sslmode=require"), undefined, ca);
    expect(env.PGSSLMODE).toBe("verify-full");
    expect(env.PGSSLROOTCERT).toBe(ca);
    rmSync(dir, { recursive: true, force: true });
  });

  test("PGSSLROOTCERT follows the client rule: system is system roots, a directory is refused", () => {
    expect(connectionEnv(url(""), undefined, "system").PGSSLROOTCERT).toBe("system");
    const dir = mkdtempSync(join(tmpdir(), "db-ca-"));
    expect(() => connectionEnv(url(""), undefined, dir)).toThrow(UsageError);
    expect(() => connectionEnv(url(""), undefined, join(dir, "missing"))).toThrow(UsageError);
    rmSync(dir, { recursive: true, force: true });
  });

  test("a trust or routing url parameter is refused by name, and an unencoded password is refused", () => {
    expect(() => connectionEnv(url("?sslrootcert=/x/ca.pem"), undefined, "")).toThrow(
      /"sslrootcert"/,
    );
    expect(() => connectionEnv(url("?port=1"), undefined, "")).toThrow(/"port"/);
    expect(() =>
      connectionEnv("postgres://u:p@w@aws-0.pooler.supabase.com:5432/postgres#x@h", undefined, ""),
    ).toThrow(/percent-encode the password/);
  });

  test("an unknown sslmode is not echoed in the error", () => {
    expect(() => connectionEnv(url("?sslmode=require;password=Zq9"), undefined, "")).toThrow(
      /an unknown sslmode/,
    );
  });

  test("disable, allow and prefer are refused before any command runs", () => {
    for (const mode of ["disable", "allow", "prefer"]) {
      expect(() => connectionEnv(url(`?sslmode=${mode}`))).toThrow(UsageError);
      const h = harness(LOCAL, () => 0, { PROD_DATABASE_URL: url(`?sslmode=${mode}`) });
      expect(() => execute(parseArgs(["backup", "--target", "prod"]), h.deps)).toThrow(/TLS/);
      expect(h.calls).toEqual([]);
      rmSync(h.root, { recursive: true, force: true });
    }
  });

  test("local hosts keep today's behaviour", () => {
    expect(connectionEnv("postgres://u:p@db:5432/postgres").PGSSLMODE).toBeUndefined();
    expect(connectionEnv("postgres://u:p@db:5432/postgres?sslmode=disable").PGSSLMODE).toBe(
      "disable",
    );
  });
});
