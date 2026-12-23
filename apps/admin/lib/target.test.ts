import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshState } from "@myblog/db/hosted-state";
import {
  assertHostKind,
  assertUrlMatchesTarget,
  checkDisplayedTarget,
  connectResolved,
  currentTarget,
  resolveTarget,
} from "./target.ts";

const ENV = {
  DATABASE_URL_OWNER_ADMIN: "postgres://owner_admin:a@db:5432/postgres",
  PROD_OWNER_ADMIN_URL: "postgres://owner_admin:b@prod.example:5432/postgres",
};

describe("a leftover target file", () => {
  let dir = "";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "admin-target-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("never moves a write off the local database, whatever it says", async () => {
    const file = join(dir, ".admin-target");
    for (const content of ["prod\n", "staging\n"]) {
      writeFileSync(file, content);
      const env = { ...ENV, ADMIN_TARGET_FILE: file };
      expect(resolveTarget(env)).toEqual({ target: "local", url: ENV.DATABASE_URL_OWNER_ADMIN });
      expect(currentTarget(env)).toBe("local");
    }
  });

  test("a hand-built prod pair is refused before a pool opens", () => {
    expect(() => connectResolved({ target: "prod", url: ENV.PROD_OWNER_ADMIN_URL }, ENV)).toThrow(
      "local working copy",
    );
  });
});

describe("host kind", () => {
  const withUrl = (url: string) => ({ DATABASE_URL_OWNER_ADMIN: url });
  test("the connection must point at a local host", () => {
    for (const host of ["127.0.0.1", "localhost", "db", "[::1]"]) {
      const url = `postgres://owner_admin:a@${host}:5432/postgres`;
      expect(resolveTarget(withUrl(url)).url).toBe(url);
    }
  });
  test("a remote host is refused", () => {
    const env = withUrl("postgres://owner_admin:a@prod.example:5432/postgres");
    expect(() => resolveTarget(env)).toThrow("local host");
  });
  test("a host override in the query string is refused", () => {
    const url = "postgres://owner_admin:a@db:5432/postgres?host=prod.example";
    expect(() => resolveTarget(withUrl(url))).toThrow("override its host");
  });
  test("an unparsable URL is refused without being echoed", () => {
    expect(() => resolveTarget(withUrl("secret-pass word"))).toThrow("not a valid URL");
    expect(() => resolveTarget(withUrl("secret-pass word"))).not.toThrow("secret-pass");
  });
});

describe("checkDisplayedTarget", () => {
  test("passes when the page showed the current target", () => {
    expect(checkDisplayedTarget("local", "local")).toBe("ok");
    expect(checkDisplayedTarget("prod", "prod")).toBe("ok");
  });
  test("reports a mismatch when the target moved after the page rendered", () => {
    expect(checkDisplayedTarget("local", "prod")).toBe("stale");
    expect(checkDisplayedTarget("prod", "local")).toBe("stale");
  });
  test("a missing or unknown displayed target is invalid, never ok", () => {
    for (const shown of [null, undefined, "", "staging", "PROD"]) {
      expect(checkDisplayedTarget(shown, "local")).toBe("invalid");
    }
  });
  test("the invalid state matches only an invalid target", () => {
    expect(checkDisplayedTarget("invalid", "invalid")).toBe("ok");
    expect(checkDisplayedTarget("invalid", "local")).toBe("stale");
    expect(checkDisplayedTarget("local", "invalid")).toBe("stale");
  });
});

describe("resolveTarget", () => {
  test("without the local URL it throws and the target is invalid", () => {
    expect(() => resolveTarget({})).toThrow("DATABASE_URL_OWNER_ADMIN is not set");
    expect(currentTarget({})).toBe("invalid");
  });
});

describe("assertUrlMatchesTarget", () => {
  test("trips when the URL is not the configured one", () => {
    expect(() => assertUrlMatchesTarget("local", ENV.PROD_OWNER_ADMIN_URL, ENV)).toThrow();
  });
});

describe("connectResolved", () => {
  test("opens an owner_admin pool lazily for the local URL", async () => {
    const connection = connectResolved({ target: "local", url: ENV.DATABASE_URL_OWNER_ADMIN }, ENV);
    expect(connection.role).toBe("owner_admin");
    await connection.close();
  });
});

describe("a switch to the hosted database", () => {
  const REF = "abcdefghijklmnopqrst";
  const HOST = "aws-0-eu-west-1.pooler.supabase.com";
  const owner = `postgres://owner_admin.${REF}:owner-password-made@${HOST}:5432/postgres`;
  let root: string;
  let env: Record<string, string>;

  const state = (over: object) =>
    writeFileSync(
      join(root, "supabase", "state.json"),
      JSON.stringify({ ...freshState(REF), ...over }),
    );

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "target-"));
    mkdirSync(join(root, "supabase"));
    const hosted = {
      address: `postgresql://postgres.${REF}:root-password@${HOST}:5432/postgres`,
      webReader: "reader-password-made",
      indexer: "indexer-password-made",
      ownerAdmin: "owner-password-made",
      salt: "salt",
    };
    writeFileSync(
      join(root, "connections.json"),
      JSON.stringify({ version: 1, services: {}, hosted }),
    );
    env = { ...ENV, MYBLOG_HOSTED_DIR: join(root, "supabase") };
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test("is local until the owner switches", () => {
    expect(resolveTarget(env).target).toBe("local");
    state({ use: "local" });
    expect(resolveTarget(env).target).toBe("local");
  });

  test("uses exactly the saved host as owner_admin, and no other remote address", () => {
    state({ use: "hosted" });
    expect(resolveTarget(env)).toEqual({ target: "prod", url: owner });
    expect(() => assertHostKind(owner, env)).not.toThrow();
    for (const other of [
      owner.replace(HOST, "aws-0-us-east-1.pooler.supabase.com"),
      owner.replace("owner_admin.", "postgres."),
      ENV.PROD_OWNER_ADMIN_URL,
    ]) {
      expect(() => assertHostKind(other, env)).toThrow("local host");
      expect(() => connectResolved({ target: "prod", url: other }, env)).toThrow("saved database");
    }
    const stale = { target: "local" as const, url: ENV.DATABASE_URL_OWNER_ADMIN };
    expect(() => connectResolved(stale, env)).toThrow("now uses the online database");
  });

  test("is never read by a process that was not told where it is", () => {
    state({ use: "hosted" });
    expect(resolveTarget({ ...env, MYBLOG_HOSTED_DIR: "" }).target).toBe("local");
    expect(() => assertHostKind(owner, ENV)).toThrow("local host");
  });

  test.each([
    ["a switch is running", { use: "local", job: { verb: "switch", state: "running" } }],
    ["the project is another", { use: "hosted", ref: "zzzzzzzzzzzzzzzzzzzz" }],
  ])("is invalid, never local, while %s", (_name, over) => {
    state(over);
    expect(currentTarget(env)).toBe("invalid");
  });

  test("is invalid when the state file is damaged or the address is gone", () => {
    writeFileSync(join(root, "supabase", "state.json"), "{ half");
    expect(currentTarget(env)).toBe("invalid");
    state({ use: "hosted" });
    rmSync(join(root, "connections.json"));
    expect(currentTarget(env)).toBe("invalid");
  });
});

describe("the one door to the database", () => {
  test("no other admin file opens a connection, so none can miss a switch", () => {
    const root = join(import.meta.dir, "..");
    const opening = [...new Bun.Glob("{app,lib}/**/*.{ts,tsx}").scanSync(root)].filter(
      (file) =>
        !/\.test\.tsx?$/.test(file) &&
        /\b(connect|postgres)\(/.test(readFileSync(join(root, file), "utf8")),
    );
    expect(opening).toEqual(["lib/target.ts"]);
  });
});
