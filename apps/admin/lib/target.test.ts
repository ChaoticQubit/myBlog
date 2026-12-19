import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertUrlMatchesTarget,
  connectResolved,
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
