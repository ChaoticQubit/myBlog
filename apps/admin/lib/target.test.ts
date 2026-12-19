import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertUrlMatchesTarget,
  checkDisplayedTarget,
  connectResolved,
  currentTarget,
  parseTarget,
  readTarget,
  resolveTarget,
  targetFilePath,
  writeTarget,
} from "./target.ts";

const ENV = {
  DATABASE_URL_OWNER_ADMIN: "postgres://owner_admin:a@db:5432/postgres",
  PROD_OWNER_ADMIN_URL: "postgres://owner_admin:b@prod.example:5432/postgres",
};

let dir = "";
let file = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "admin-target-"));
  file = join(dir, ".admin-target");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("parseTarget", () => {
  test("accepts local, prod and empty", () => {
    expect(parseTarget("local\n")).toBe("local");
    expect(parseTarget(" prod ")).toBe("prod");
    expect(parseTarget("")).toBe("local");
  });
  test("rejects anything else", () => {
    expect(() => parseTarget("production")).toThrow();
    expect(() => parseTarget("LOCAL")).toThrow();
  });
});

describe("readTarget", () => {
  test("a missing file is local", () => {
    expect(readTarget(file)).toBe("local");
  });
  test("reads prod", () => {
    writeFileSync(file, "prod\n");
    expect(readTarget(file)).toBe("prod");
  });
  test("a corrupt file throws instead of guessing", () => {
    writeFileSync(file, "stage\n");
    expect(() => readTarget(file)).toThrow();
  });
});

describe("writeTarget", () => {
  test("writes local and prod", () => {
    writeTarget(file, "prod", ENV);
    expect(readFileSync(file, "utf8")).toBe("prod\n");
    writeTarget(file, "local", {});
    expect(readFileSync(file, "utf8")).toBe("local\n");
  });
  test("refuses prod without PROD_OWNER_ADMIN_URL and leaves the file alone", () => {
    writeFileSync(file, "local\n");
    expect(() => writeTarget(file, "prod", {})).toThrow("PROD_OWNER_ADMIN_URL");
    expect(readFileSync(file, "utf8")).toBe("local\n");
  });
  test("refuses an unknown target", () => {
    expect(() => writeTarget(file, "staging" as never, ENV)).toThrow();
  });
  test("refuses prod when the prod URL points at a local host", () => {
    const env = { ...ENV, PROD_OWNER_ADMIN_URL: "postgres://owner_admin:b@db:5432/postgres" };
    writeFileSync(file, "local\n");
    expect(() => writeTarget(file, "prod", env)).toThrow("local host");
    expect(readFileSync(file, "utf8")).toBe("local\n");
  });
  test("leaves no staging file behind", () => {
    writeTarget(file, "prod", ENV);
    writeTarget(file, "local", ENV);
    expect(readdirSync(dir)).toEqual([".admin-target"]);
  });
  test("never writes through a symlink at the old predictable staging name", () => {
    const victim = join(dir, "victim");
    writeFileSync(victim, "keep\n");
    symlinkSync(victim, `${file}.${process.pid}.tmp`);
    writeTarget(file, "prod", ENV);
    expect(readFileSync(victim, "utf8")).toBe("keep\n");
    expect(readFileSync(file, "utf8")).toBe("prod\n");
  });
  test("writes the file with mode 0600", () => {
    writeTarget(file, "prod", ENV);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("host kind", () => {
  const withUrls = (local: string, prod: string) => ({
    DATABASE_URL_OWNER_ADMIN: local,
    PROD_OWNER_ADMIN_URL: prod,
  });
  test("a local target must resolve to a local host", () => {
    for (const host of ["127.0.0.1", "localhost", "db", "[::1]"]) {
      const url = `postgres://owner_admin:a@${host}:5432/postgres`;
      expect(resolveTarget(withUrls(url, ENV.PROD_OWNER_ADMIN_URL), file).target).toBe("local");
    }
  });
  test("a local target holding a remote host is refused", () => {
    const env = withUrls("postgres://owner_admin:a@prod.example:5432/postgres", "x");
    expect(() => resolveTarget(env, file)).toThrow("local host");
  });
  test("a prod target holding a local host is refused", () => {
    writeFileSync(file, "prod\n");
    for (const host of ["127.0.0.1", "localhost", "db", "[::1]"]) {
      const url = `postgres://owner_admin:b@${host}:5432/postgres`;
      expect(() => resolveTarget(withUrls("x", url), file)).toThrow("not be a local host");
    }
  });
  test("a host override in the query string is refused", () => {
    const url = "postgres://owner_admin:b@prod.example:5432/postgres?host=127.0.0.1";
    writeFileSync(file, "prod\n");
    expect(() => resolveTarget(withUrls("x", url), file)).toThrow();
  });
  test("an unparsable URL is refused", () => {
    writeFileSync(file, "prod\n");
    expect(() => resolveTarget(withUrls("x", "not a url"), file)).toThrow();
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
  test("local uses the local owner_admin URL", () => {
    expect(resolveTarget(ENV, file)).toEqual({
      target: "local",
      url: ENV.DATABASE_URL_OWNER_ADMIN,
    });
  });
  test("prod uses PROD_OWNER_ADMIN_URL", () => {
    writeFileSync(file, "prod\n");
    expect(resolveTarget(ENV, file)).toEqual({ target: "prod", url: ENV.PROD_OWNER_ADMIN_URL });
  });
  test("prod without the URL throws", () => {
    writeFileSync(file, "prod\n");
    expect(() => resolveTarget({ DATABASE_URL_OWNER_ADMIN: "x" }, file)).toThrow();
  });
  test("local without its URL throws", () => {
    expect(() => resolveTarget({}, file)).toThrow();
  });
});

describe("assertUrlMatchesTarget", () => {
  test("trips when the prod target holds the local URL", () => {
    expect(() => assertUrlMatchesTarget("prod", ENV.DATABASE_URL_OWNER_ADMIN, ENV)).toThrow();
  });
  test("trips when the local target holds the prod URL", () => {
    expect(() => assertUrlMatchesTarget("local", ENV.PROD_OWNER_ADMIN_URL, ENV)).toThrow();
  });
});

describe("connectResolved", () => {
  test("refuses a mismatched pair before opening a pool", () => {
    expect(() =>
      connectResolved({ target: "prod", url: ENV.DATABASE_URL_OWNER_ADMIN }, ENV),
    ).toThrow();
  });
  test("opens an owner_admin pool lazily for a matching pair", async () => {
    const connection = connectResolved({ target: "local", url: ENV.DATABASE_URL_OWNER_ADMIN }, ENV);
    expect(connection.role).toBe("owner_admin");
    await connection.close();
  });
});

describe("targetFilePath", () => {
  test("honours ADMIN_TARGET_FILE and defaults to the repo root", () => {
    expect(targetFilePath({ ADMIN_TARGET_FILE: "/x/t" }, "/r/apps/admin")).toBe("/x/t");
    expect(targetFilePath({}, "/r/apps/admin")).toBe("/r/.admin-target");
  });
});

describe("currentTarget", () => {
  test("is the resolved target", () => {
    writeFileSync(file, "prod\n");
    expect(currentTarget(ENV, file)).toBe("prod");
  });
  test("is invalid for a corrupt file, a missing prod URL or a bad URL, and never throws", () => {
    writeFileSync(file, "staging\n");
    expect(currentTarget(ENV, file)).toBe("invalid");
    writeFileSync(file, "prod\n");
    expect(currentTarget({ DATABASE_URL_OWNER_ADMIN: ENV.DATABASE_URL_OWNER_ADMIN }, file)).toBe(
      "invalid",
    );
    expect(currentTarget({ ...ENV, PROD_OWNER_ADMIN_URL: "not a url" }, file)).toBe("invalid");
  });
  test("an error from a bad URL never echoes the URL", () => {
    writeFileSync(file, "prod\n");
    const env = { ...ENV, PROD_OWNER_ADMIN_URL: "secret-pass word" };
    expect(() => resolveTarget(env, file)).toThrow("not a valid URL");
    try {
      resolveTarget(env, file);
    } catch (error) {
      expect(String(error)).not.toContain("secret-pass");
    }
  });
});
