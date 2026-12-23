/**
 * The jobs the backup helper runs on the hosted database: check, set up, copy, switch and back.
 * It is the only code that signs in there as postgres. Every job can be run again.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Role } from "../packages/db/src/client.ts";
import {
  type Address,
  type HostedSecrets,
  parseAddress,
  readHostedSecrets,
  roleUrl,
} from "../packages/db/src/hosted.ts";
import {
  freshState,
  type HostedState,
  type Job,
  ROOT_FILE,
  readState,
  type Verb,
  writeState,
} from "../packages/db/src/hosted-state.ts";
import { backup, connectionEnv, type Deps, migrate, type Run, stamp } from "./db.ts";

export type HostedDeps = {
  readonly root: string;
  readonly dir: string;
  readonly connections: string;
  readonly localUrl: string;
  readonly hostSuffix: string;
  readonly rootPem: string;
  readonly run: Run;
  readonly now: () => Date;
  readonly log: (line: string) => void;
};

/** A sentence that is safe to show and log: it never holds anything a server or a file said. */
export class Refused extends Error {}

export type Project = {
  readonly address: Address;
  readonly secrets: HostedSecrets;
  readonly url: string;
};

const MIGRATIONS = "packages/db/migrations";
const APP_ROLES = [
  ["web_reader", "webReader"],
  ["indexer", "indexer"],
  ["owner_admin", "ownerAdmin"],
] as const satisfies readonly (readonly [Role, keyof HostedSecrets])[];
const SITE_WRITES = "chat_budget";
const SEEDED = ["settings", SITE_WRITES];
const NAME = /^[a-z_][a-z0-9_]*$/;
const SAME_TEXT =
  "SET timezone = 'UTC'; SET datestyle = 'ISO, YMD'; SET extra_float_digits = 1; SET bytea_output = 'hex'; SET intervalstyle = 'postgres';";

export function readProject(deps: Pick<HostedDeps, "connections" | "hostSuffix">): Project {
  const secrets = readHostedSecrets(deps.connections);
  if (!secrets) throw new Refused("No database address is saved.");
  const read = parseAddress(secrets.address, deps.hostSuffix);
  if (!read.ok) throw new Refused(read.reason);
  const url = roleUrl(read.address, "postgres", read.address.password);
  return { address: read.address, secrets, url };
}

/** The values scripts/db.ts reads for its prod target, taken from the saved project. */
export function prodValues({ address, secrets, url }: Project): Record<string, string> {
  return {
    PROD_DATABASE_URL: url,
    PROD_WEB_READER_PASSWORD: secrets.webReader,
    PROD_INDEXER_PASSWORD: secrets.indexer,
    PROD_OWNER_ADMIN_PASSWORD: secrets.ownerAdmin,
    PROD_OWNER_ADMIN_URL: roleUrl(address, "owner_admin", secrets.ownerAdmin),
    PROD_INDEXER_URL: roleUrl(address, "indexer", secrets.indexer),
  };
}

function dbDeps(deps: HostedDeps, project: Project | null): Deps {
  return {
    run: deps.run,
    env: { DATABASE_URL_LOCAL: deps.localUrl },
    dotenv: () => (project ? prodValues(project) : {}),
    now: deps.now,
    root: deps.root,
    log: deps.log,
  };
}

/** Waits out the second, because two backups made within one would share a file name. */
function freeName(deps: HostedDeps, target: "local" | "prod"): void {
  while (existsSync(join(deps.root, "backups", `${target}-${stamp(deps.now())}.sql`))) {
    Bun.sleepSync(250);
  }
}

/** One backup of the database the dashboard is using. */
export function backUpInUse(deps: HostedDeps): void {
  const hosted = readState(deps.dir)?.use === "hosted";
  const target = hosted ? "prod" : "local";
  freeName(deps, target);
  try {
    withRoot(deps, () => backup(dbDeps(deps, hosted ? readProject(deps) : null), target));
  } catch (error) {
    throw new Refused(sentence(error));
  }
}

function withRoot<T>(deps: HostedDeps, work: () => T): T {
  mkdirSync(deps.dir, { recursive: true, mode: 0o700 });
  const file = join(deps.dir, ROOT_FILE);
  writeFileSync(file, deps.rootPem, { mode: 0o600 });
  const before = process.env.PGSSLROOTCERT;
  process.env.PGSSLROOTCERT = file;
  try {
    return work();
  } finally {
    if (before === undefined) delete process.env.PGSSLROOTCERT;
    else process.env.PGSSLROOTCERT = before;
  }
}

function sql(deps: HostedDeps, url: string, script: string, oneTransaction = false): string[] {
  const flags = oneTransaction ? ["--single-transaction"] : [];
  const result = deps.run(
    "psql",
    ["-X", "-q", "-At", "-F", "|", "-v", "ON_ERROR_STOP=1", ...flags, "-f", "-"],
    { env: connectionEnv(url), input: script },
  );
  if (result.status !== 0) throw new Error(result.stderr.trim().split("\n")[0] ?? "psql failed");
  return result.stdout.split("\n").filter((line) => line !== "");
}

const named = (name: string): string => {
  assert(NAME.test(name), "a table name is not a plain name");
  return `public."${name}"`;
};

const TABLES = `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace
  AND relkind IN ('r', 'p') AND relname <> 'schema_migrations' ORDER BY relname;`;

const RELATIONS = `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace
  AND relkind IN ('r', 'p', 'v', 'm', 'f')
  UNION ALL SELECT p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
  AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e');`;

/** Each table as "rows|hash" and each sequence as "seq:name", read with the same text settings. */
function hashQueries(tables: readonly string[]): string {
  const rows = tables.map(
    (table) =>
      `SELECT '${table}', count(*), coalesce(md5(string_agg(h, '' ORDER BY h COLLATE "C")), '') FROM (SELECT md5(x::text) AS h FROM ${named(table)} x) s;`,
  );
  return [
    ...rows,
    "SELECT 'seq:' || sequencename, last_value, '' FROM pg_sequences WHERE schemaname = 'public' ORDER BY 1;",
  ].join("\n");
}

function readHashes(lines: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    lines.map((line) => {
      const [name = "", count = "", hash = ""] = line.split("|");
      return [name, `${count}|${hash}`];
    }),
  );
}

export function hashes(deps: HostedDeps, url: string): Record<string, string> {
  const tables = sql(deps, url, TABLES);
  return readHashes(sql(deps, url, `${SAME_TEXT}\n${hashQueries(tables)}`, true));
}

const differing = (
  a: Record<string, string>,
  b: Record<string, string>,
  ignored: (name: string) => boolean = () => false,
): string[] =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((name) => !ignored(name) && a[name] !== b[name])
    .sort();

const notOurData = (name: string) => name === SITE_WRITES || name.startsWith("seq:");

const rowCount = (held: Record<string, string>): number =>
  Object.entries(held)
    .filter(([name]) => !name.startsWith("seq:"))
    .reduce((sum, [, value]) => sum + Number(value.split("|")[0]), 0);

type Work = { readonly deps: HostedDeps; readonly project: Project; state: HostedState };
type Plan = readonly (readonly [string, () => void])[];

const migrationFiles = (root: string) =>
  readdirSync(join(root, MIGRATIONS)).filter((name) => name.endsWith(".sql"));

const applied = (deps: HostedDeps, url: string): string[] | null => {
  const known = sql(deps, url, "SELECT to_regclass('public.schema_migrations') IS NOT NULL;");
  return known[0] === "t"
    ? sql(deps, url, "SELECT name FROM public.schema_migrations ORDER BY name;")
    : null;
};

function reach({ deps, project }: Work): void {
  const [server = ""] = sql(deps, project.url, "SHOW server_version_num;");
  const client = /\) (\d+)\./.exec(deps.run("pg_dump", ["--version"], { env: {} }).stdout)?.[1];
  const major = Math.floor(Number(server) / 10_000);
  assert(client !== undefined && major > 0, "a version could not be read");
  if (major > Number(client)) {
    throw new Refused(
      `The project runs Postgres ${major} and this computer's tools are version ${client}, so a backup would fail.`,
    );
  }
}

function notNewer(deps: HostedDeps, names: readonly string[]): void {
  const files = new Set(migrationFiles(deps.root));
  if (names.some((name) => !files.has(name))) {
    throw new Refused("The project's tables are newer than this code. Update the code first.");
  }
}

/** True when the project holds nothing at all, so what follows is all ours. */
function inspect({ deps, project }: Work): boolean {
  const found = sql(deps, project.url, RELATIONS);
  const names = applied(deps, project.url);
  if (names === null) {
    if (found.length === 0) return true;
    throw new Refused("The project already holds tables that are not this site's.");
  }
  notNewer(deps, names);
  const ours = new Set(sql(deps, deps.localUrl, RELATIONS));
  if (found.some((name) => !ours.has(name) && name !== "schema_migrations")) {
    throw new Refused("The project already holds tables that are not this site's.");
  }
  return false;
}

function signIn({ deps, project }: Work): void {
  for (const [role, field] of APP_ROLES) {
    const url = roleUrl(project.address, role, project.secrets[field]);
    const [who = ""] = sql(deps, url, "SELECT current_user;");
    assert.equal(who.split(".")[0], role, "a role signed in as another");
  }
}

const PUBLIC_API = `WITH api AS (
  SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role'))
SELECT DISTINCT c.relname FROM api, pg_class c WHERE c.relnamespace = 'public'::regnamespace AND
  CASE
    WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
      has_table_privilege(api.rolname, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
      OR has_any_column_privilege(api.rolname, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
    WHEN c.relkind = 'S' THEN has_sequence_privilege(api.rolname, c.oid, 'USAGE, SELECT, UPDATE')
    ELSE false
  END
UNION
SELECT DISTINCT p.proname FROM api, pg_proc p WHERE p.pronamespace = 'public'::regnamespace
  AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  AND has_function_privilege(api.rolname, p.oid, 'EXECUTE')
ORDER BY 1;`;

export function reachableByApi(deps: HostedDeps, url: string): string[] {
  return sql(deps, url, PUBLIC_API);
}

function setUp(work: Work): Plan {
  let empty = false;
  return [
    ["Connect and check the server version", () => reach(work)],
    [
      "Look at what the project holds",
      () => {
        if (work.state.use === "hosted") {
          notNewer(work.deps, applied(work.deps, work.project.url) ?? []);
        } else {
          empty = inspect(work);
        }
      },
    ],
    [
      "Create the tables and roles",
      () => {
        freeName(work.deps, "prod");
        migrate(dbDeps(work.deps, work.project), "prod", MIGRATIONS, true);
      },
    ],
    ["Check that each role can sign in", () => signIn(work)],
    [
      "Check that the public API reaches nothing",
      () => {
        const open = reachableByApi(work.deps, work.project.url);
        if (open.length > 0) {
          throw new Refused(
            `The project's public API can reach: ${open.slice(0, 5).join(", ")}. Nothing more is done until it cannot.`,
          );
        }
        if (empty) work.state.baseline = hashes(work.deps, work.project.url);
        work.state.setUp = true;
      },
    ],
  ];
}

function untouched(work: Work): void {
  const now = hashes(work.deps, work.project.url);
  const { baseline, sending } = work.state;
  if (sending && differing(now, sending, notOurData).length === 0) return;
  const changed = baseline
    ? differing(now, baseline, notOurData).length > 0
    : Object.entries(now).some(
        ([name, value]) =>
          !name.startsWith("seq:") && !SEEDED.includes(name) && !value.startsWith("0|"),
      );
  if (changed) {
    throw new Refused(
      "The online database has content that did not come from here, so nothing was copied over it.",
    );
  }
}

type Snapshot = {
  readonly folder: string;
  readonly columns: ReadonlyMap<string, string>;
  readonly held: Record<string, string>;
};

const COLUMNS = `SELECT c.relname, string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum)
  FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
  AND c.relname <> 'schema_migrations' AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
  GROUP BY c.relname ORDER BY c.relname;`;

/** Every table's rows and hashes from one repeatable read, so they describe the same moment. */
function snapshot(deps: HostedDeps, folder: string): Snapshot {
  const columns = new Map(
    sql(deps, deps.localUrl, COLUMNS).map((line) => line.split("|") as [string, string]),
  );
  const copies = [...columns].map(
    ([table, list]) => `\\copy ${named(table)} (${list}) TO '${join(folder, table)}'`,
  );
  const script = [
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;",
    SAME_TEXT,
    hashQueries([...columns.keys()]),
    ...copies,
    "COMMIT;",
  ].join("\n");
  return { folder, columns, held: readHashes(sql(deps, deps.localUrl, script)) };
}

const REFERENCES = `SELECT c.relname, f.relname FROM pg_constraint k
  JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class f ON f.oid = k.confrelid
  WHERE k.contype = 'f' AND k.connamespace = 'public'::regnamespace AND c.oid <> f.oid;`;

/** The tables in an order that puts every referenced table before the ones that point at it. */
export function loadOrder(
  tables: readonly string[],
  references: readonly (readonly [string, string])[],
): string[] {
  const done = new Set<string>();
  while (done.size < tables.length) {
    const next = tables.filter(
      (table) =>
        !done.has(table) && references.every(([from, to]) => from !== table || done.has(to)),
    );
    assert(next.length > 0, "the tables reference each other in a circle");
    for (const table of next) done.add(table);
  }
  return [...done];
}

/** Replaces the hosted rows with the snapshot in one transaction, so it lands whole or not at all. */
function load(deps: HostedDeps, url: string, { folder, columns, held }: Snapshot): void {
  const tables = loadOrder(
    [...columns.keys()],
    sql(deps, url, REFERENCES).map((line) => line.split("|") as [string, string]),
  );
  const sequences = Object.entries(held)
    .filter(([name]) => name.startsWith("seq:"))
    .map(([name, value]) => {
      const sequence = named(name.slice("seq:".length));
      const last = value.split("|")[0];
      return last
        ? `SELECT setval('${sequence}', ${Number(last)}, true);`
        : `ALTER SEQUENCE ${sequence} RESTART;`;
    });
  const script = [
    SAME_TEXT,
    ...tables.map((table) => `ALTER TABLE ${named(table)} DISABLE TRIGGER USER;`),
    `TRUNCATE ${tables.map(named).join(", ")};`,
    ...tables.map(
      (table) => `\\copy ${named(table)} (${columns.get(table)}) FROM '${join(folder, table)}'`,
    ),
    ...sequences,
    ...tables.map((table) => `ALTER TABLE ${named(table)} ENABLE TRIGGER USER;`),
  ].join("\n");
  sql(deps, url, script, true);
}

function copy(work: Work): Plan {
  const { deps, project } = work;
  let taken: Snapshot | null = null;
  const folder = join(deps.dir, "copy");
  return [
    [
      "Back up this computer's database",
      () => {
        freeName(deps, "local");
        backup(dbDeps(deps, null), "local");
      },
    ],
    [
      "Check that nothing online would be overwritten",
      () => {
        const [here, there] = [applied(deps, deps.localUrl), applied(deps, project.url)];
        if (JSON.stringify(here) !== JSON.stringify(there)) {
          throw new Refused(
            "The tables here and online are not the same version. Migrate this computer, then run Set up again.",
          );
        }
        untouched(work);
      },
    ],
    [
      "Read this computer's content",
      () => {
        rmSync(folder, { recursive: true, force: true });
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        taken = snapshot(deps, folder);
        work.state.sending = taken.held;
      },
    ],
    [
      "Write it online",
      () => {
        assert(taken !== null, "nothing was read to write");
        work.state.copy = null;
        load(deps, project.url, taken);
      },
    ],
    [
      "Compare every table",
      () => {
        assert(taken !== null, "nothing was read to compare");
        const online = hashes(deps, project.url);
        const different = differing(taken.held, online);
        work.state.baseline = online;
        delete work.state.sending;
        work.state.copy = {
          at: deps.now().toISOString(),
          equal: different.length === 0,
          tables: taken.columns.size,
          rows: rowCount(online),
        };
        rmSync(folder, { recursive: true, force: true });
        if (different.length > 0) {
          throw new Refused(
            `The copy is not equal: ${different.join(", ")}. This computer's database stays in use.`,
          );
        }
      },
    ],
  ];
}

function switchOver(work: Work): Plan {
  const { deps, project } = work;
  return [
    [
      "Compare every table again",
      () => {
        if (!work.state.copy?.equal) throw new Refused("Copy the content and compare it first.");
        const here = hashes(deps, deps.localUrl);
        const there = hashes(deps, project.url);
        if (differing(there, work.state.baseline ?? {}, notOurData).length > 0) {
          throw new Refused(
            "The online database has changes this computer does not have. It cannot be switched to or copied over from here yet.",
          );
        }
        const different = differing(here, there, (name) => name === SITE_WRITES);
        if (different.length > 0) {
          throw new Refused(
            `Something changed since the copy: ${different.join(", ")}. Copy again, then switch.`,
          );
        }
      },
    ],
    [
      "Switch the dashboard",
      () => {
        work.state.use = "hosted";
      },
    ],
  ];
}

function plan(verb: Exclude<Verb, "back">, work: Work): Plan {
  const { state } = work;
  if (verb === "check") return [["Connect and check the server version", () => reach(work)]];
  if (state.use === "hosted" && verb !== "setup") {
    throw new Refused(
      "The dashboard is using the online database. Go back to this computer first.",
    );
  }
  if (verb === "setup") return setUp(work);
  if (!state.setUp) throw new Refused("Set up the project first.");
  return verb === "copy" ? copy(work) : switchOver(work);
}

const REASONS: readonly (readonly [RegExp, string])[] = [
  [/password authentication failed/i, "The database password was refused."],
  [/certificate/i, "The server's certificate could not be checked, so nothing was sent."],
  [
    /could not translate|could not connect|connection to server|timeout|refused/i,
    "The project did not answer.",
  ],
  [/permission denied/i, "The database user is not allowed to do this."],
];

/** A fixed sentence for whatever went wrong; what the server said stays out of it. */
export function sentence(error: unknown): string {
  if (error instanceof Refused) return error.message;
  const said = error instanceof Error ? error.message : "";
  return (
    REASONS.find(([shape]) => shape.test(said))?.[1] ??
    "This step failed. Run it again; the steps already done are kept."
  );
}

/** Going back needs no address, so a damaged or removed one can never keep the dashboard online. */
function goBack(deps: HostedDeps): HostedState {
  const state = readState(deps.dir) ?? freshState("");
  state.use = "local";
  state.job = {
    verb: "back",
    state: "done",
    words: "",
    steps: [{ title: "Switch back to this computer", state: "done" }],
  };
  writeState(deps.dir, state);
  return state;
}

/** Runs one job and writes its steps as they go, so the dashboard can show them. */
export function runJob(deps: HostedDeps, verb: Verb): HostedState {
  if (verb === "back") return goBack(deps);
  const kept = readState(deps.dir);
  let project: Project;
  try {
    project = readProject(deps);
  } catch (error) {
    const state = kept ?? freshState("");
    state.job = { verb, state: "failed", words: sentence(error), steps: [] };
    writeState(deps.dir, state);
    return state;
  }
  if (kept?.use === "hosted" && kept.ref !== project.address.ref) {
    kept.job = {
      verb,
      state: "failed",
      words: "The saved address is for another project. Go back to this computer first.",
      steps: [],
    };
    writeState(deps.dir, kept);
    return kept;
  }
  const state = kept?.ref === project.address.ref ? kept : freshState(project.address.ref);
  const job: Job = { verb, state: "running", words: "", steps: [] };
  state.job = job;
  const work: Work = { deps, project, state };
  withRoot(deps, () => {
    try {
      const steps = plan(verb, work);
      job.steps.push(...steps.map(([title]) => ({ title, state: "waiting" as const })));
      for (const [index, [, run]] of steps.entries()) {
        const step = job.steps[index];
        assert(step, "every step of a plan is listed");
        step.state = "running";
        writeState(deps.dir, state);
        run();
        step.state = "done";
      }
      job.state = "done";
    } catch (error) {
      job.state = "failed";
      job.words = sentence(error);
      for (const step of job.steps) if (step.state === "running") step.state = "failed";
      deps.log(`${verb} failed: ${job.words}`);
    }
    writeState(deps.dir, state);
  });
  return state;
}
