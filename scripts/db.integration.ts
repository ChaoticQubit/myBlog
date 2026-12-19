import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, type Deps, migrate, realRun, restore } from "./db.ts";

const root = mkdtempSync(join(tmpdir(), "db-it-"));
const dir = join(root, "migrations");
mkdirSync(dir);
writeFileSync(
  join(dir, "0001_probe.sql"),
  "CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;\nCREATE TABLE probe (id int PRIMARY KEY, label text NOT NULL, e extensions.vector(3));\nINSERT INTO probe VALUES (1, 'alpha', '[1,2,3]');\n",
);

const url = process.env.DATABASE_URL_LOCAL ?? "";
const scratch = `it_${randomBytes(6).toString("hex")}`;

function scratchUrl(): string {
  if (url === "") return "";
  const u = new URL(url);
  u.pathname = `/${scratch}`;
  return u.toString();
}

const logs: string[] = [];
const deps: Deps = {
  run: realRun,
  env: { ...process.env, DATABASE_URL_LOCAL: scratchUrl() },
  dotenv: () => ({}),
  now: () => new Date(),
  root,
  log: (l) => logs.push(l),
};

const embedUrl = process.env.EMBED_URL ?? "";
const embedSecret = process.env.EMBED_SECRET ?? "";

function sql(database: string, statement: string): string {
  const r = realRun("psql", ["-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", statement], {
    env: pg(database),
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}

function pg(database: string): Record<string, string> {
  const u = new URL(url);
  return {
    PGHOST: u.hostname,
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: database,
  };
}

const created: string[] = [];
let dumpFile = "";
beforeAll(() => {
  sql("postgres", `CREATE DATABASE ${scratch}`);
});
afterAll(() => {
  for (const d of created) sql("postgres", `DROP DATABASE IF EXISTS "${d}" WITH (FORCE)`);
  sql("postgres", `DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`);
  rmSync(root, { recursive: true, force: true });
});

describe("local database round trip", () => {
  test("migrate applies once and is idempotent", () => {
    sql(scratch, "CREATE SCHEMA IF NOT EXISTS extensions");
    expect(migrate(deps, "local", dir)).toEqual(["0001_probe.sql"]);
    expect(migrate(deps, "local", dir)).toEqual([]);
    expect(sql(scratch, "SELECT count(*) FROM schema_migrations")).toBe("1");
  });

  test("a failing migration rolls back and records nothing", () => {
    const bad = join(root, "bad");
    mkdirSync(bad);
    writeFileSync(join(bad, "0001_probe.sql"), readFileSync(join(dir, "0001_probe.sql"), "utf8"));
    writeFileSync(join(bad, "0002_broken.sql"), "CREATE TABLE half (id int);\nSELECT nope();\n");
    expect(() => migrate(deps, "local", bad)).toThrow(/0002_broken/);
    expect(sql(scratch, "SELECT to_regclass('public.half') IS NULL")).toBe("t");
    expect(sql(scratch, "SELECT count(*) FROM schema_migrations")).toBe("1");
  });

  test("backup then restore into a fresh database reproduces the data", () => {
    dumpFile = backup(deps, "local");
    expect(readdirSync(join(root, "backups"))).toContain(dumpFile.split("/").at(-1) ?? "");
    const name = restore(deps, dumpFile, null, false);
    created.push(name);
    expect(sql(name, "SELECT label FROM probe WHERE id = 1")).toBe("alpha");
    expect(sql(name, "SELECT e FROM probe WHERE id = 1")).toBe("[1,2,3]");
    expect(sql(name, "SELECT count(*) FROM schema_migrations")).toBe("1");
  });

  test("restore refuses a database that already has tables unless --replace", () => {
    const name = created[0] ?? "";
    expect(() => restore(deps, dumpFile, name, false)).toThrow(/--replace/);
    expect(restore(deps, dumpFile, name, true)).toBe(name);
  });
});

describe("restore failure", () => {
  const broken = () => {
    const file = join(root, "broken.sql");
    writeFileSync(file, "CREATE TABLE t2 (id int);\nSELECT 1/0;\n");
    return file;
  };
  const databases = () => sql("postgres", "SELECT count(*) FROM pg_database");

  test("a failing dump leaves the replaced database untouched", () => {
    const victim = `it_${randomBytes(4).toString("hex")}`;
    created.push(victim);
    sql("postgres", `CREATE DATABASE ${victim}`);
    sql(
      victim,
      "CREATE SCHEMA keep; CREATE TABLE keep.k (id int); CREATE TABLE precious (id int); INSERT INTO precious VALUES (7)",
    );
    const before = databases();
    expect(() => restore(deps, broken(), victim, true)).toThrow(/restore failed/);
    expect(sql(victim, "SELECT id FROM precious")).toBe("7");
    expect(sql(victim, "SELECT to_regclass('public.t2') IS NULL")).toBe("t");
    expect(sql(victim, "SELECT to_regclass('keep.k') IS NOT NULL")).toBe("t");
    expect(databases()).toBe(before);
  });

  test("a failing dump into a new name creates nothing", () => {
    const name = `it_${randomBytes(4).toString("hex")}`;
    const before = databases();
    expect(() => restore(deps, broken(), name, false)).toThrow(/restore failed/);
    expect(sql("postgres", `SELECT count(*) FROM pg_database WHERE datname = '${name}'`)).toBe("0");
    expect(databases()).toBe(before);
  });

  test("a good dump replaces the public data and keeps the other schemas and database grants", () => {
    const name = created[0] ?? "";
    sql(name, "CREATE SCHEMA keep; CREATE TABLE keep.k (id int)");
    sql(name, "INSERT INTO probe VALUES (2, 'stale', '[1,1,1]')");
    sql("postgres", `REVOKE TEMPORARY ON DATABASE "${name}" FROM PUBLIC`);
    expect(restore(deps, dumpFile, name, true)).toBe(name);
    expect(sql(name, "SELECT count(*) FROM probe")).toBe("1");
    expect(sql(name, "SELECT to_regclass('keep.k') IS NOT NULL")).toBe("t");
    expect(sql("postgres", `SELECT has_database_privilege('public', '${name}', 'TEMPORARY')`)).toBe(
      "f",
    );
  });
});

describe("embed function", () => {
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${embedUrl}/embed`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const auth = { "x-embed-secret": embedSecret };

  test("returns 384 normalized numbers per input", async () => {
    const res = await post({ input: ["hello world", "second"] }, auth);
    expect(res.status).toBe(200);
    const { embeddings } = (await res.json()) as { embeddings: number[][] };
    expect(embeddings.length).toBe(2);
    for (const e of embeddings) {
      expect(e.length).toBe(384);
      expect(e.reduce((a, x) => a + x * x, 0)).toBeCloseTo(1, 3);
    }
  }, 240_000);

  test("rejects bad requests with 4xx and no stack trace", async () => {
    const cases: [Promise<Response>, number][] = [
      [fetch(`${embedUrl}/embed`), 405],
      [post({ input: ["a"] }), 401],
      [post({ input: ["a"] }, { "x-embed-secret": "wrong" }), 401],
      [post("{bad", auth), 400],
      [post({ input: [] }, auth), 400],
      [post({ input: [1] }, auth), 400],
      [post({ input: ["x".repeat(8001)] }, auth), 400],
      [post({ input: Array(65).fill("a") }, auth), 400],
      [post({ nope: 1 }, auth), 400],
    ];
    for (const [pending, status] of cases) {
      const res = await pending;
      expect(res.status).toBe(status);
      const text = await res.text();
      expect(text).not.toMatch(/at |\.ts:\d|Error:/);
    }
  });
});
