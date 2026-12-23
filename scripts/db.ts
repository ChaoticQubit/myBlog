import assert from "node:assert/strict";
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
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
import {
  decideSslMode,
  forbiddenParameter,
  isLocalHost,
  misencodedPassword,
  resolveTrust,
  TlsPolicyError,
} from "../packages/db/src/tls.ts";

export type Target = "local" | "prod";

export type Command =
  | { kind: "up" }
  | { kind: "migrate"; target: Target; dir: string; setPasswords: boolean }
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
  dotenv: () => Record<string, string>;
  now: () => Date;
  root: string;
  log: (line: string) => void;
};

export class UsageError extends Error {}

const MIGRATION_NAME = /^\d{4}_[A-Za-z0-9_-]+\.sql$/;
const DATABASE_NAME = /^[a-z][a-z0-9_]{0,62}$/;
const EXTENSIONS_SCHEMA = "extensions";
const REQUIRED_EXTENSIONS = ["vector", "pg_trgm"];
const DEFAULT_MIGRATIONS_DIR = "packages/db/migrations";
const APP_ROLES = ["web_reader", "indexer", "owner_admin"] as const;
const PASSWORD_VARIABLES = {
  local: {
    web_reader: "WEB_READER_PASSWORD",
    indexer: "INDEXER_PASSWORD",
    owner_admin: "OWNER_ADMIN_PASSWORD",
  },
  prod: {
    web_reader: "PROD_WEB_READER_PASSWORD",
    indexer: "PROD_INDEXER_PASSWORD",
    owner_admin: "PROD_OWNER_ADMIN_PASSWORD",
  },
} as const;
const PASSWORD_SHAPE = /^[A-Za-z0-9_-]{16,128}$/;
const SCRAM_ITERATIONS = 4096;

export type RoleLimits = {
  connectionLimit: number;
  settings: readonly (readonly [string, string])[];
  tempFileLimit: string;
};

export const ROLE_LIMITS: Record<"web_reader" | "indexer", RoleLimits> = {
  web_reader: {
    connectionLimit: 20,
    settings: [
      ["statement_timeout", "8s"],
      ["idle_in_transaction_session_timeout", "10s"],
      ["lock_timeout", "2s"],
      ["work_mem", "8MB"],
    ],
    tempFileLimit: "64MB",
  },
  indexer: {
    connectionLimit: 4,
    settings: [
      ["statement_timeout", "60s"],
      ["idle_in_transaction_session_timeout", "30s"],
      ["lock_timeout", "5s"],
      ["work_mem", "32MB"],
    ],
    tempFileLimit: "512MB",
  },
};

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
      const { flags, bools } = takeFlags(rest, ["--target", "--dir"], ["--set-passwords"]);
      return {
        kind: "migrate",
        target: parseTarget(flags.get("--target")),
        dir: flags.get("--dir") ?? DEFAULT_MIGRATIONS_DIR,
        setPasswords: bools.has("--set-passwords"),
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
        "usage: db.ts up | migrate --target local|prod [--dir DIR] [--set-passwords] | backup --target local|prod | restore --from FILE [--database NAME] [--replace]",
      );
  }
}

export function connectionEnv(
  url: string,
  database?: string,
  rootCert: string = process.env.PGSSLROOTCERT ?? "",
): Record<string, string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UsageError("database url is not a valid URL");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new UsageError("database url must start with postgres:// or postgresql://");
  }
  if (misencodedPassword(url, parsed)) {
    throw new UsageError("database url is not a valid URL; percent-encode the password");
  }
  const forbidden = forbiddenParameter(parsed.searchParams);
  if (forbidden !== null) {
    throw new UsageError(
      `database url must not carry the "${forbidden}" parameter; set it in the environment or the url authority`,
    );
  }
  const env: Record<string, string> = {
    PGHOST: parsed.hostname.replace(/^\[|\]$/g, ""),
    PGPORT: parsed.port || "5432",
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
    PGDATABASE: database ?? (decodeURIComponent(parsed.pathname.slice(1)) || "postgres"),
    PGCONNECT_TIMEOUT: "10",
  };
  assert(env.PGHOST !== "", "connection host is empty");
  let sslmode: string | null;
  let trustPath = "system";
  try {
    const trust = resolveTrust(rootCert);
    if (trust.kind === "file") trustPath = trust.path;
    sslmode = decideSslMode(
      env.PGHOST ?? "",
      parsed.searchParams.get("sslmode"),
      trust.kind === "file",
    );
  } catch (error) {
    if (error instanceof TlsPolicyError) throw new UsageError(error.message);
    throw error;
  }
  if (sslmode === "verify-full" || sslmode === "verify-ca") {
    env.PGSSLMODE = "verify-full";
    env.PGSSLROOTCERT = trustPath;
  } else if (sslmode !== null) {
    env.PGSSLMODE = sslmode;
  }
  return env;
}

export function hostOf(url: string): string {
  return connectionEnv(url).PGHOST ?? "";
}

export function parseDotenv(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    let value = line.slice(eq + 1).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
      value = value.slice(1, -1);
    }
    values[line.slice(0, eq).trim()] = value;
  }
  return values;
}

export function readDotenvFile(root: string): Record<string, string> {
  const file = join(root, ".env");
  return existsSync(file) ? parseDotenv(readFileSync(file, "utf8")) : {};
}

export function resolveUrl(
  target: Target,
  env: Deps["env"],
  dotenv: Deps["dotenv"] = () => ({}),
): string {
  if (target === "prod") {
    const url = dotenv().PROD_DATABASE_URL ?? "";
    if (url === "")
      throw new UsageError("PROD_DATABASE_URL is not set in .env; refusing to touch prod");
    if (isLocalHost(hostOf(url))) {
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
  if (!isLocalHost(hostOf(url))) {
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
  const lines = text.trim().split("\n");
  return lines.find((line) => line.includes("ERROR:")) ?? lines[0] ?? "";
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
  const url = resolveUrl(target, deps.env, deps.dotenv);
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

export function scramVerifier(password: string, salt: Buffer = randomBytes(16)): string {
  const salted = pbkdf2Sync(password, salt, SCRAM_ITERATIONS, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();
  const b64 = (b: Buffer) => b.toString("base64");
  return `SCRAM-SHA-256$${SCRAM_ITERATIONS}:${b64(salt)}$${b64(storedKey)}:${b64(serverKey)}`;
}

function rolePasswordSql(
  target: Target,
  env: Record<string, string | undefined>,
  setPasswords: boolean,
): string {
  if (target === "prod" && !setPasswords) return "";
  const variables = PASSWORD_VARIABLES[target];
  const statements: string[] = [];
  const missing: string[] = [];
  for (const role of APP_ROLES) {
    const name = variables[role];
    const password = env[name] ?? "";
    if (password === "") {
      missing.push(name);
      continue;
    }
    if (!PASSWORD_SHAPE.test(password)) {
      throw new UsageError(`${name} must be 16 to 128 letters, digits, "_" or "-"`);
    }
    statements.push(
      `DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname = '${role}') THEN ALTER ROLE ${role} PASSWORD '${scramVerifier(password)}'; END IF; END $$;`,
    );
  }
  if (target === "prod" && missing.length > 0) {
    throw new UsageError(`--set-passwords needs ${missing.join(", ")} in .env`);
  }
  return statements.join("\n");
}

function roleList(): string {
  return APP_ROLES.map((r) => `'${r}'`).join(", ");
}

export function roleHardeningSql(): string {
  const blocks = (Object.keys(ROLE_LIMITS) as (keyof typeof ROLE_LIMITS)[]).map((role) => {
    const limits = ROLE_LIMITS[role];
    const sets = limits.settings.map(
      ([key, value]) => `ALTER ROLE ${role} SET ${key} = '${value}';`,
    );
    return [
      `ALTER ROLE ${role} CONNECTION LIMIT ${limits.connectionLimit};`,
      ...sets,
      `BEGIN ALTER ROLE ${role} SET temp_file_limit = '${limits.tempFileLimit}'; EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'temp_file_limit for ${role} needs a superuser'; END;`,
    ].join("\n      ");
  });
  return `DO $do$
DECLARE
  r text;
  d record;
BEGIN
  FOREACH r IN ARRAY ARRAY[${roleList()}] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      IF (SELECT rolsuper FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('ALTER ROLE %I NOSUPERUSER', r);
      END IF;
      EXECUTE format('ALTER ROLE %I NOCREATEROLE NOINHERIT', r);
      IF (SELECT rolcreatedb FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('ALTER ROLE %I NOCREATEDB', r);
      END IF;
      IF (SELECT rolreplication FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('ALTER ROLE %I NOREPLICATION', r);
      END IF;
      IF (SELECT rolbypassrls FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('ALTER ROLE %I NOBYPASSRLS', r);
      END IF;
      EXECUTE format('ALTER ROLE %I RESET ALL', r);
      FOR d IN
        SELECT db.datname FROM pg_db_role_setting s
        JOIN pg_database db ON db.oid = s.setdatabase
        JOIN pg_roles ro ON ro.oid = s.setrole
        WHERE ro.rolname = r
      LOOP
        EXECUTE format('ALTER ROLE %I IN DATABASE %I RESET ALL', r, d.datname);
      END LOOP;
    END IF;
  END LOOP;
  ${blocks
    .map(
      (body, i) =>
        `IF EXISTS (SELECT FROM pg_roles WHERE rolname = '${Object.keys(ROLE_LIMITS)[i]}') THEN
      ${body}
  END IF;`,
    )
    .join("\n  ")}
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
  IF EXISTS (SELECT FROM pg_roles WHERE rolname IN (${roleList()}) AND rolbypassrls) THEN
    RAISE EXCEPTION 'an app role has BYPASSRLS';
  END IF;
  IF EXISTS (
    SELECT FROM pg_roles
    WHERE rolname IN ('web_reader', 'indexer') AND has_database_privilege(rolname, current_database(), 'TEMPORARY')
  ) THEN
    RAISE EXCEPTION 'an app role can still create temporary tables';
  END IF;
  IF EXISTS (
    SELECT FROM pg_roles
    WHERE rolname IN (${roleList()}) AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication)
  ) THEN
    RAISE EXCEPTION 'an app role has a privileged attribute';
  END IF;
  IF EXISTS (
    SELECT FROM pg_auth_members m JOIN pg_roles ro ON ro.oid = m.member
    WHERE ro.rolname IN (${roleList()})
  ) THEN
    RAISE EXCEPTION 'an app role is a member of another role';
  END IF;
END
$do$;
`;
}

export function migrate(deps: Deps, target: Target, dir: string, setPasswords = false): string[] {
  const url = resolveUrl(target, deps.env, deps.dotenv);
  const migrations = listMigrations(resolve(deps.root, dir));
  const passwords = rolePasswordSql(
    target,
    target === "prod" ? deps.dotenv() : deps.env,
    setPasswords,
  );
  if (target === "prod") backup(deps, "prod");
  const done = applyMigrations(deps, url, migrations);
  psqlOrThrow(
    deps,
    url,
    ["-q", "--single-transaction", "-f", "-"],
    "harden roles",
    roleHardeningSql(),
  );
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

function dropDatabase(deps: Deps, url: string, name: string, maintenance: string): void {
  psqlOrThrow(
    deps,
    url,
    ["-q", "-c", `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`],
    "drop database",
    undefined,
    maintenance,
  );
}

export function restore(
  deps: Deps,
  from: string,
  database: string | null,
  replace: boolean,
): string {
  const url = resolveUrl("local", deps.env, deps.dotenv);
  const file = resolve(deps.root, from);
  if (!existsSync(file) || statSync(file).size === 0) {
    throw new UsageError(`backup file not found or empty: ${file}`);
  }
  const name = database ?? `restore_${stamp(deps.now()).toLowerCase()}`;
  assert(DATABASE_NAME.test(name), "database name is invalid");
  const maintenance = name === "postgres" ? "template1" : "postgres";
  const exists = psqlOrThrow(
    deps,
    url,
    ["-At", "-c", `SELECT 1 FROM pg_database WHERE datname = '${name}'`],
    "look up database",
    undefined,
    maintenance,
  ).trim();
  if (exists !== "") {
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
  const owner = connectionEnv(url).PGUSER;
  const foreignDefaults = /^ALTER DEFAULT PRIVILEGES FOR ROLE (\S+) /;
  const dump = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => {
      const role = foreignDefaults.exec(line)?.[1];
      return role === undefined || role === owner;
    })
    .join("\n");
  const extensions = REQUIRED_EXTENSIONS.map(
    (e) => `CREATE EXTENSION IF NOT EXISTS ${e} WITH SCHEMA ${EXTENSIONS_SCHEMA};`,
  ).join("\n");
  const grants = `GRANT USAGE ON SCHEMA ${EXTENSIONS_SCHEMA} TO indexer, owner_admin;`;
  const script = `DROP SCHEMA IF EXISTS public CASCADE;\nCREATE SCHEMA IF NOT EXISTS ${EXTENSIONS_SCHEMA};\n${extensions}\n${dump}\n${grants}\n${roleHardeningSql()}`;
  if (exists === "") {
    psqlOrThrow(
      deps,
      url,
      ["-q", "-c", `CREATE DATABASE "${name}"`],
      "create database",
      undefined,
      maintenance,
    );
  }
  try {
    psqlOrThrow(deps, url, ["-q", "--single-transaction", "-f", "-"], "restore", script, name);
  } catch (error) {
    if (exists === "") dropDatabase(deps, url, name, maintenance);
    throw error;
  }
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
      migrate(deps, command.target, command.dir, command.setPasswords);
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
    dotenv: () => readDotenvFile(process.cwd()),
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
