import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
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
