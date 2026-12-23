/**
 * The hosted jobs against the stand-in: a second Postgres behind a TLS pooler that maps
 * <role>.<ref>. Start it with `docker compose --profile standin up -d --wait`.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readState, writeState } from "../packages/db/src/hosted-state";
import { realRun } from "./db";
import { backUpInUse, type HostedDeps, loadOrder, prodValues, readProject, runJob } from "./hosted";
import { createScratchDatabase, type Scratch, seedFixtureSite } from "./scratch-db";

setDefaultTimeout(180_000);

const HOST = "aws-0-test.pooler.myblog.test";
const ADMIN_PASSWORD = "standin-password-for-tests";
const CA = "/work/node_modules/.standin/ca.crt";
const PID = process.pid;
const DEFAULT_GRANTS = ["TABLES", "SEQUENCES", "FUNCTIONS"]
  .map(
    (kind) =>
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ${kind} TO anon, authenticated, service_role;`,
  )
  .join("\n");

const reachable = realRun(
  "psql",
  ["-X", "-w", "-h", "standin", "-U", "postgres", "-c", "select 1"],
  { env: { PGPASSWORD: ADMIN_PASSWORD, PGCONNECT_TIMEOUT: "3" } },
);
const skipReason =
  reachable.status === 0 && existsSync(CA)
    ? ""
    : "the stand-in is not running: docker compose --profile standin up -d --wait";
if (skipReason !== "" && process.env.REQUIRE_DB === "1") {
  throw new Error(`REQUIRE_DB=1 but ${skipReason}`);
}
const needsStandin = describe.skipIf(skipReason !== "");

let folder: string;
let local: Scratch;
let logged: string[] = [];

function standin(database: string, script: string): string {
  const result = realRun(
    "psql",
    [
      "-X",
      "-q",
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
      "-h",
      "standin",
      "-U",
      "postgres",
      "-d",
      database,
      "-f",
      "-",
    ],
    { env: { PGPASSWORD: ADMIN_PASSWORD }, input: script },
  );
  expect(result.stderr).not.toContain("ERROR");
  expect(result.status).toBe(0);
  return result.stdout.trim();
}

function here(script: string): string {
  const url = new URL(local.urlFor());
  const result = realRun(
    "psql",
    [
      "-X",
      "-q",
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
      "-d",
      url.pathname.slice(1),
      "-h",
      url.hostname,
      "-U",
      "postgres",
      "-f",
      "-",
    ],
    { env: { PGPASSWORD: decodeURIComponent(url.password) }, input: script },
  );
  expect(result.status).toBe(0);
  return result.stdout.trim();
}

type Made = { deps: HostedDeps; ref: string };

/** A fresh, empty hosted project and the helper's view of it. */
function project(tag: string, password = ADMIN_PASSWORD): Made {
  const ref = `standin${tag}${PID}`;
  standin("postgres", `DROP DATABASE IF EXISTS ${ref} WITH (FORCE);\nCREATE DATABASE ${ref};`);
  standin(ref, DEFAULT_GRANTS);
  const dir = join(folder, ref);
  const connections = join(folder, `${ref}.json`);
  const made = () => randomBytes(32).toString("base64url");
  const hosted = {
    address: `postgresql://postgres.${ref}:${password}@${HOST}:5432/postgres`,
    webReader: made(),
    indexer: made(),
    ownerAdmin: made(),
    salt: made(),
  };
  writeFileSync(connections, JSON.stringify({ version: 1, services: {}, hosted }));
  chmodSync(connections, 0o600);
  return {
    ref,
    deps: {
      root: folder,
      dir,
      connections,
      localUrl: local.urlFor(),
      hostSuffix: HOST,
      rootPem: readFileSync(CA, "utf8"),
      run: realRun,
      now: () => new Date(),
      log: (line) => logged.push(line),
    },
  };
}

beforeAll(async () => {
  if (skipReason !== "") return;
  folder = mkdtempSync(join(tmpdir(), "hosted-jobs-"));
  const link = join(folder, "packages");
  realRun("ln", ["-s", resolve(import.meta.dir, "../packages"), link], { env: {} });
  local = createScratchDatabase(`hosted_local_${PID}`);
  await seedFixtureSite(local);
});

afterAll(() => {
  local?.drop();
  if (folder) rmSync(folder, { recursive: true, force: true });
});

describe("the load order", () => {
  test("puts a referenced table before the ones that point at it", () => {
    expect(
      loadOrder(
        ["a", "b", "c"],
        [
          ["a", "b"],
          ["b", "c"],
        ],
      ),
    ).toEqual(["c", "b", "a"]);
    expect(() =>
      loadOrder(
        ["a", "b"],
        [
          ["a", "b"],
          ["b", "a"],
        ],
      ),
    ).toThrow("circle");
  });
});

needsStandin("set up, copy, compare, switch and back", () => {
  let made: Made;
  const url = () => readProject(made.deps).url;
  const job = (verb: Parameters<typeof runJob>[1]) => runJob(made.deps, verb).job;

  beforeAll(() => {
    made = project("main");
  });

  test("copy is refused before set up", () => {
    expect(job("copy")).toMatchObject({ state: "failed", words: "Set up the project first." });
  });

  test("set up migrates, gives each role its password and leaves the public API shut", () => {
    expect(job("setup")).toMatchObject({ state: "done" });
    const state = readState(made.deps.dir);
    expect(state?.setUp).toBe(true);
    expect(state?.baseline).not.toBeNull();
    const values = prodValues(readProject(made.deps));
    const owner = new URL(values.PROD_OWNER_ADMIN_URL ?? "");
    const signed = realRun("psql", ["-X", "-At", "-c", "select current_user"], {
      env: {
        PGHOST: owner.hostname,
        PGPORT: "6543",
        PGUSER: owner.username,
        PGPASSWORD: decodeURIComponent(owner.password),
        PGDATABASE: "postgres",
        PGSSLMODE: "verify-full",
        PGSSLROOTCERT: CA,
      },
    });
    expect(signed.stdout.trim()).toBe("owner_admin");
  });

  test("set up can be run again", () => {
    expect(job("setup")).toMatchObject({ state: "done" });
  });

  test("a step that fails is named, and the next run carries on from there", () => {
    standin(made.ref, "GRANT SELECT ON public.settings TO anon;");
    const failed = job("setup");
    expect(failed?.words).toContain("public API can reach: settings");
    expect(failed?.steps.map((step) => step.state)).toEqual([
      "done",
      "done",
      "done",
      "done",
      "failed",
    ]);
    standin(made.ref, "REVOKE SELECT ON public.settings FROM anon;");
    expect(job("setup")).toMatchObject({ state: "done" });
  });

  test("switch is refused before a copy", () => {
    expect(job("switch")?.words).toBe("Copy the content and compare it first.");
  });

  test("copies every table and image, and proves them equal", () => {
    const state = runJob(made.deps, "copy");
    expect(state.job).toMatchObject({ state: "done", words: "" });
    expect(state.copy).toMatchObject({ equal: true });
    expect(state.copy?.rows).toBeGreaterThan(20);
    const bytes =
      "select md5(string_agg(md5(bytes), '' order by hash)), count(*) from public.blobs;";
    expect(standin(made.ref, bytes)).toBe(here(bytes));
    expect(here(bytes)).not.toEndWith("|0");
    const next = "select last_value from pg_sequences where sequencename = 'releases_id_seq';";
    expect(standin(made.ref, next)).toBe(here(next));
    expect(readFileSync(join(made.deps.dir, "state.json"), "utf8")).not.toContain(ADMIN_PASSWORD);
  });

  test("the database in use is backed up through the pooler, and can still be migrated", () => {
    const state = readState(made.deps.dir) as NonNullable<ReturnType<typeof readState>>;
    writeState(made.deps.dir, { ...state, use: "hosted" });
    mkdirSync(join(folder, "backups"), { recursive: true });
    const before = readdirSync(join(folder, "backups"));
    backUpInUse(made.deps);
    const added = readdirSync(join(folder, "backups")).filter((name) => !before.includes(name));
    expect(added).toHaveLength(1);
    expect(added[0]).toStartWith("prod-");
    expect(readFileSync(join(folder, "backups", added[0] ?? ""), "utf8")).toContain(
      "CREATE TABLE public.articles",
    );
    expect(job("setup")).toMatchObject({ state: "done" });
    expect(readState(made.deps.dir)?.use).toBe("hosted");
    job("back");
  });

  test("an address for another project never flips a hosted dashboard back by itself", () => {
    const state = readState(made.deps.dir) as NonNullable<ReturnType<typeof readState>>;
    writeState(made.deps.dir, { ...state, use: "hosted", ref: "anotherproject" });
    expect(job("setup")?.words).toContain("another project");
    expect(readState(made.deps.dir)?.use).toBe("hosted");
    writeState(made.deps.dir, state);
  });

  test("copy can be run again", () => {
    expect(job("copy")).toMatchObject({ state: "done" });
  });

  test("a change made here since the copy stops the switch until it is copied again", () => {
    here(
      "update public.settings set value = value where key = (select min(key) from public.settings);",
    );
    expect(job("switch")?.words).toContain("Something changed since the copy: settings");
    expect(readState(made.deps.dir)?.use).toBe("local");
    expect(job("copy")).toMatchObject({ state: "done" });
    expect(job("switch")).toMatchObject({ state: "done" });
    expect(readState(made.deps.dir)?.use).toBe("hosted");
  });

  test("nothing is written over the online database while it is in use, or after it changed", () => {
    expect(job("copy")?.words).toContain("Go back to this computer first");
    expect(job("back")).toMatchObject({ state: "done" });
    expect(readState(made.deps.dir)?.use).toBe("local");
    standin(made.ref, "UPDATE public.settings SET updated_at = now() + interval '1 day';");
    const before = standin(made.ref, "select max(updated_at) from public.settings;");
    expect(job("switch")?.words).toContain("changes this computer does not have");
    expect(job("copy")?.words).toContain("did not come from here");
    expect(standin(made.ref, "select max(updated_at) from public.settings;")).toBe(before);
    expect(url()).toContain(`postgres.${made.ref}`);
  });
});

needsStandin("a line that drops once the copy has landed", () => {
  test("leaves a copy that can be made again, and still guards what others wrote", () => {
    const made = project("dropped");
    expect(runJob(made.deps, "setup").job?.state).toBe("done");
    let landed = false;
    const dropping: typeof realRun = (command, args, options) => {
      if (landed) return { status: 2, stdout: "", stderr: "connection to server was lost" };
      const result = realRun(command, args, options);
      landed = options.input?.includes("TRUNCATE") ?? false;
      return result;
    };
    const failed = runJob({ ...made.deps, run: dropping }, "copy");
    expect(landed).toBe(true);
    expect(failed.job).toMatchObject({ state: "failed", words: "The project did not answer." });
    expect(runJob(made.deps, "switch").job?.words).toBe("Copy the content and compare it first.");
    here("UPDATE public.settings SET updated_at = now();");
    expect(runJob(made.deps, "copy").job).toMatchObject({ state: "done", words: "" });

    landed = false;
    runJob({ ...made.deps, run: dropping }, "copy");
    standin(made.ref, "UPDATE public.settings SET updated_at = now() + interval '1 day';");
    expect(runJob(made.deps, "copy").job?.words).toContain("did not come from here");
  });
});

needsStandin("a copy that does not come out equal", () => {
  test("is said, with the table named, and the switch stays shut", () => {
    const made = project("unequal");
    expect(runJob(made.deps, "setup").job?.state).toBe("done");
    standin(
      made.ref,
      "ALTER TABLE public.media_assets ALTER COLUMN updated_at TYPE timestamptz(0);",
    );
    const state = runJob(made.deps, "copy");
    expect(state.job?.words).toContain("The copy is not equal: media_assets.");
    expect(state.copy?.equal).toBe(false);
    expect(runJob(made.deps, "switch").job?.words).toBe("Copy the content and compare it first.");
    expect(readState(made.deps.dir)?.use).toBe("local");
  });
});

needsStandin("what set up will not touch", () => {
  test("a project with tables of its own", () => {
    const made = project("foreign");
    standin(made.ref, "CREATE TABLE public.theirs (id int);");
    expect(runJob(made.deps, "setup").job?.words).toBe(
      "The project already holds tables that are not this site's.",
    );
    expect(standin(made.ref, "select to_regclass('public.schema_migrations') is null;")).toBe("t");
  });

  test("tables newer than this code", () => {
    const made = project("newer");
    standin(
      made.ref,
      "CREATE TABLE public.schema_migrations (name text primary key, checksum text, applied_at timestamptz default now()); INSERT INTO public.schema_migrations VALUES ('9999_later.sql', 'x');",
    );
    expect(runJob(made.deps, "setup").job?.words).toContain("newer than this code");
  });

  test("a wrong password, which is never said back", () => {
    const made = project("wrong", "not-the-right-password-9");
    logged = [];
    const state = runJob(made.deps, "check");
    expect(state.job?.words).toBe("The database password was refused.");
    expect(JSON.stringify(state) + logged.join()).not.toContain("not-the-right");
  });

  test("a certificate that does not chain to the saved root", () => {
    const made = project("cert");
    const other = {
      ...made.deps,
      rootPem: readFileSync("/etc/ssl/certs/ca-certificates.crt", "utf8"),
    };
    expect(runJob(other, "check").job?.words).toBe(
      "The server's certificate could not be checked, so nothing was sent.",
    );
  });
});
