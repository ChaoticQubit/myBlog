import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";

export type Target = "local" | "prod";

export type Command =
  | { kind: "up" }
  | { kind: "migrate"; target: Target; dir: string }
  | { kind: "backup"; target: Target }
  | { kind: "restore"; from: string; database: string | null; replace: boolean };

export type RunResult = { status: number; stdout: string; stderr: string };
export type Run = (
  cmd: string,
  args: string[],
  opts: { env: Record<string, string>; input?: string },
) => RunResult;

export type Deps = {
  run: Run;
  env: Record<string, string | undefined>;
  now: () => Date;
  root: string;
  log: (line: string) => void;
};

export class UsageError extends Error {}

const LOCAL_HOSTS = new Set(["db", "localhost", "127.0.0.1", "::1", "[::1]"]);
const MIGRATION_NAME = /^\d{4}_[A-Za-z0-9_-]+\.sql$/;
const DATABASE_NAME = /^[a-z][a-z0-9_]{0,62}$/;
const EXTENSIONS_SCHEMA = "extensions";
const REQUIRED_EXTENSIONS = ["vector", "pg_trgm"];
const DEFAULT_MIGRATIONS_DIR = "packages/db/migrations";
const ROLE_PASSWORDS = [
  ["web_reader", "WEB_READER_PASSWORD"],
  ["indexer", "INDEXER_PASSWORD"],
  ["owner_admin", "OWNER_ADMIN_PASSWORD"],
] as const;
const PASSWORD_SHAPE = /^[A-Za-z0-9_-]{16,128}$/;

function takeFlags(
  args: string[],
  valued: string[],
  boolean: string[],
): { flags: Map<string, string>; bools: Set<string> } {
  const flags = new Map<string, string>();
  const bools = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg : arg.slice(0, eq);
    if (boolean.includes(name) && eq === -1) {
      bools.add(name);
    } else if (valued.includes(name)) {
      const value = eq === -1 ? args[++i] : arg.slice(eq + 1);
      if (value === undefined || value === "" || value.startsWith("--")) {
        throw new UsageError(`${name} needs a value`);
      }
      if (flags.has(name)) throw new UsageError(`${name} given twice`);
      flags.set(name, value);
    } else {
      throw new UsageError(`unknown argument: ${arg}`);
    }
  }
  return { flags, bools };
}

function parseTarget(value: string | undefined): Target {
  if (value === "local" || value === "prod") return value;
  throw new UsageError("--target must be local or prod");
}

export function parseArgs(argv: string[]): Command {
  const [verb, ...rest] = argv;
  switch (verb) {
    case "up": {
      takeFlags(rest, [], []);
      return { kind: "up" };
    }
    case "migrate": {
      const { flags } = takeFlags(rest, ["--target", "--dir"], []);
      return {
        kind: "migrate",
        target: parseTarget(flags.get("--target")),
        dir: flags.get("--dir") ?? DEFAULT_MIGRATIONS_DIR,
      };
    }
    case "backup": {
      const { flags } = takeFlags(rest, ["--target"], []);
      return { kind: "backup", target: parseTarget(flags.get("--target")) };
    }
    case "restore": {
      const { flags, bools } = takeFlags(rest, ["--from", "--target", "--database"], ["--replace"]);
      const target = flags.get("--target");
      if (target !== undefined && target !== "local") {
        throw new UsageError("restore only runs against the local database");
      }
      const from = flags.get("--from");
      if (from === undefined) throw new UsageError("restore needs --from FILE");
      const database = flags.get("--database") ?? null;
      if (database !== null && !DATABASE_NAME.test(database)) {
        throw new UsageError("--database must match [a-z][a-z0-9_]{0,62}");
      }
      return { kind: "restore", from, database, replace: bools.has("--replace") };
    }
    default:
      throw new UsageError(
        "usage: db.ts up | migrate --target local|prod [--dir DIR] | backup --target local|prod | restore --from FILE [--database NAME] [--replace]",
      );
  }
}

export function connectionEnv(url: string, database?: string): Record<string, string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UsageError("database url is not a valid URL");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new UsageError("database url must start with postgres:// or postgresql://");
  }
  const env: Record<string, string> = {
    PGHOST: parsed.hostname.replace(/^\[|\]$/g, ""),
    PGPORT: parsed.port || "5432",
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
    PGDATABASE: database ?? (decodeURIComponent(parsed.pathname.slice(1)) || "postgres"),
    PGCONNECT_TIMEOUT: "10",
  };
  const ssl = parsed.searchParams.get("sslmode");
  if (ssl) env.PGSSLMODE = ssl;
  assert(env.PGHOST !== "", "connection host is empty");
  return env;
}

export function hostOf(url: string): string {
  return connectionEnv(url).PGHOST ?? "";
}

export function resolveUrl(target: Target, env: Deps["env"]): string {
  if (target === "prod") {
    const url = env.PROD_DATABASE_URL ?? "";
    if (url === "") throw new UsageError("PROD_DATABASE_URL is not set; refusing to touch prod");
    if (LOCAL_HOSTS.has(hostOf(url))) {
      throw new UsageError("PROD_DATABASE_URL points at a local host; refusing");
    }
    return url;
  }
  let url = env.DATABASE_URL_LOCAL ?? "";
  if (url === "") {
    const password = env.DB_PASSWORD ?? "";
    if (password === "") throw new UsageError("DATABASE_URL_LOCAL and DB_PASSWORD are not set");
    url = `postgres://postgres:${encodeURIComponent(password)}@db:5432/postgres`;
  }
  if (!LOCAL_HOSTS.has(hostOf(url))) {
    throw new UsageError("DATABASE_URL_LOCAL does not point at a local host; refusing");
  }
  return url;
}

export function stamp(now: Date): string {
  return now
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replace(/[-:]/g, "");
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

function psql(deps: Deps, url: string, args: string[], input?: string, database?: string) {
  return deps.run("psql", ["-X", "-v", "ON_ERROR_STOP=1", ...args], {
    env: connectionEnv(url, database),
    input,
  });
}

function psqlOrThrow(
  deps: Deps,
  url: string,
  args: string[],
  what: string,
  input?: string,
  database?: string,
): string {
  const result = psql(deps, url, args, input, database);
  if (result.status !== 0) throw new Error(`${what} failed: ${firstLine(result.stderr)}`);
  return result.stdout;
}

export function backup(deps: Deps, target: Target): string {
  const url = resolveUrl(target, deps.env);
  const dir = join(deps.root, "backups");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const final = join(dir, `${target}-${stamp(deps.now())}.sql`);
  if (existsSync(final)) throw new Error(`backup file already exists: ${final}`);
  const partial = `${final}.partial`;
  const result = deps.run("pg_dump", ["--schema=public", "--no-owner", "--file", partial], {
    env: connectionEnv(url),
  });
  if (result.status !== 0) {
    rmSync(partial, { force: true });
    throw new Error(`backup failed: ${firstLine(result.stderr)}`);
  }
  if (!existsSync(partial) || statSync(partial).size === 0) {
    rmSync(partial, { force: true });
    throw new Error("backup failed: pg_dump wrote an empty file");
  }
  renameSync(partial, final);
  chmodSync(final, 0o600);
  deps.log(`backup ${target} -> ${final}`);
  return final;
}

function listMigrations(dir: string): { name: string; sql: string; checksum: string }[] {
  if (!existsSync(dir)) throw new UsageError(`migrations directory not found: ${dir}`);
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  return files.map((name) => {
    if (!MIGRATION_NAME.test(name)) {
      throw new UsageError(`migration name must look like 0001_name.sql: ${name}`);
    }
    const sql = readFileSync(join(dir, name), "utf8");
    return { name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
  });
}

function rolePasswordSql(env: Deps["env"]): string {
  const statements: string[] = [];
  for (const [role, name] of ROLE_PASSWORDS) {
    const password = env[name] ?? "";
    if (password === "") continue;
    if (!PASSWORD_SHAPE.test(password)) {
      throw new UsageError(`${name} must be 16 to 128 letters, digits, "_" or "-"`);
    }
    statements.push(
      `DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname = '${role}') THEN ALTER ROLE ${role} PASSWORD '${password}'; END IF; END $$;`,
    );
  }
  return statements.join("\n");
}

export function migrate(deps: Deps, target: Target, dir: string): string[] {
  const url = resolveUrl(target, deps.env);
  const migrations = listMigrations(resolve(deps.root, dir));
  const passwords = rolePasswordSql(deps.env);
  if (target === "prod") backup(deps, "prod");
  const done = applyMigrations(deps, url, migrations);
  if (passwords !== "") {
    psqlOrThrow(deps, url, ["-q", "-f", "-"], "set role passwords", passwords);
    deps.log("role passwords set");
  }
  return done;
}

function applyMigrations(
  deps: Deps,
  url: string,
  migrations: { name: string; sql: string; checksum: string }[],
): string[] {
  psqlOrThrow(
    deps,
    url,
    [
      "-q",
      "-c",
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
    ],
    "create schema_migrations",
  );
  const listing = psqlOrThrow(
    deps,
    url,
    ["-At", "-F", "|", "-c", "SELECT name, checksum FROM schema_migrations ORDER BY name"],
    "read schema_migrations",
  );
  const applied = new Map<string, string>();
  for (const line of listing.split("\n")) {
    if (line === "") continue;
    const [name, checksum] = line.split("|");
    assert(name !== undefined && checksum !== undefined, "malformed schema_migrations row");
    applied.set(name, checksum);
  }
  const onDisk = new Set(migrations.map((m) => m.name));
  for (const name of applied.keys()) {
    if (!onDisk.has(name)) throw new Error(`applied migration is missing on disk: ${name}`);
  }
  const lastApplied = [...applied.keys()].sort().at(-1) ?? "";
  const done: string[] = [];
  for (const m of migrations) {
    const have = applied.get(m.name);
    if (have !== undefined) {
      if (have !== m.checksum) throw new Error(`migration changed after it was applied: ${m.name}`);
      continue;
    }
    if (m.name < lastApplied)
      throw new Error(`migration is older than the last applied: ${m.name}`);
    const input = `${m.sql}\n;\nINSERT INTO schema_migrations (name, checksum) VALUES ('${m.name}', '${m.checksum}');\n`;
    psqlOrThrow(deps, url, ["-q", "--single-transaction", "-f", "-"], `migration ${m.name}`, input);
    deps.log(`applied ${m.name}`);
    done.push(m.name);
  }
  if (done.length === 0) deps.log("nothing to apply");
  return done;
}

export function restore(
  deps: Deps,
  from: string,
  database: string | null,
  replace: boolean,
): string {
  const url = resolveUrl("local", deps.env);
  const file = resolve(deps.root, from);
  if (!existsSync(file) || statSync(file).size === 0) {
    throw new UsageError(`backup file not found or empty: ${file}`);
  }
  const name = database ?? `restore_${stamp(deps.now()).toLowerCase()}`;
  assert(DATABASE_NAME.test(name), "database name is invalid");
  const maintenance = "postgres";
  const exists = psqlOrThrow(
    deps,
    url,
    ["-At", "-c", `SELECT 1 FROM pg_database WHERE datname = '${name}'`],
    "look up database",
    undefined,
    maintenance,
  ).trim();
  if (exists === "") {
    psqlOrThrow(
      deps,
      url,
      ["-q", "-c", `CREATE DATABASE "${name}"`],
      "create database",
      undefined,
      maintenance,
    );
  } else {
    const tables = psqlOrThrow(
      deps,
      url,
      ["-At", "-c", "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'"],
      "inspect database",
      undefined,
      name,
    ).trim();
    if (tables !== "0" && !replace) {
      throw new UsageError(`database ${name} already has tables; pass --replace to overwrite it`);
    }
  }
  const extensions = REQUIRED_EXTENSIONS.map(
    (e) => `CREATE EXTENSION IF NOT EXISTS ${e} WITH SCHEMA ${EXTENSIONS_SCHEMA};`,
  ).join("\n");
  psqlOrThrow(
    deps,
    url,
    [
      "-q",
      "--single-transaction",
      "-c",
      `DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA IF NOT EXISTS ${EXTENSIONS_SCHEMA}; ${extensions}`,
    ],
    "prepare database",
    undefined,
    name,
  );
  const owner = connectionEnv(url).PGUSER;
  const foreignDefaults = /^ALTER DEFAULT PRIVILEGES FOR ROLE (\S+) /;
  const dump = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => {
      const role = foreignDefaults.exec(line)?.[1];
      return role === undefined || role === owner;
    })
    .join("\n");
  psqlOrThrow(deps, url, ["-q", "--single-transaction", "-f", "-"], "restore", dump, name);
  deps.log(`restored ${file} into database ${name}`);
  return name;
}

function missingSecrets(env: Deps["env"]): string[] {
  return ["DB_PASSWORD", "EMBED_SECRET"].filter((k) => (env[k] ?? "") === "");
}

function up(deps: Deps): void {
  const missing = missingSecrets(deps.env);
  if (missing.length > 0) throw new UsageError(`set ${missing.join(", ")} in .env first`);
  const result = deps.run(
    "docker",
    ["compose", "--profile", "supabase", "up", "-d", "--wait", "db", "functions"],
    { env: {} },
  );
  if (result.status !== 0) {
    throw new UsageError(
      "docker is not available here; run on the host: docker compose --profile supabase up -d --wait",
    );
  }
  deps.log("db and functions are healthy");
}

export function execute(command: Command, deps: Deps): void {
  switch (command.kind) {
    case "up":
      up(deps);
      return;
    case "migrate":
      migrate(deps, command.target, command.dir);
      return;
    case "backup":
      backup(deps, command.target);
      return;
    case "restore":
      restore(deps, command.from, command.database, command.replace);
      return;
  }
}

export const realRun: Run = (cmd, args, opts) => {
  try {
    const proc = Bun.spawnSync([cmd, ...args], {
      env: { PATH: process.env.PATH ?? "", ...opts.env },
      stdin: opts.input === undefined ? "ignore" : Buffer.from(opts.input),
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      status: proc.exitCode ?? 1,
      stdout: proc.stdout.toString(),
      stderr: proc.stderr.toString(),
    };
  } catch (error) {
    return { status: 127, stdout: "", stderr: `${cmd}: ${(error as Error).message}` };
  }
};

if (import.meta.main) {
  const deps: Deps = {
    run: realRun,
    env: process.env,
    now: () => new Date(),
    root: process.cwd(),
    log: (line) => console.log(line),
  };
  try {
    execute(parseArgs(process.argv.slice(2)), deps);
  } catch (error) {
    console.error(`db: ${(error as Error).message}`);
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
