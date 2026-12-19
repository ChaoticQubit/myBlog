import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeAll, connect } from "./client.ts";
import {
  decideSslMode,
  forbiddenParameter,
  isLocalHost,
  misencodedPassword,
  resolveTrust,
  TlsPolicyError,
} from "./tls.ts";

const REMOTE = "aws-0.pooler.supabase.com";

describe("decideSslMode", () => {
  test("a remote host with no sslmode gets verify-full", () => {
    expect(decideSslMode(REMOTE, null)).toBe("verify-full");
    expect(decideSslMode(REMOTE, "")).toBe("verify-full");
  });

  test("a remote host keeps verify-full and raises verify-ca to it", () => {
    expect(decideSslMode(REMOTE, "verify-full")).toBe("verify-full");
    expect(decideSslMode(REMOTE, "VERIFY-FULL")).toBe("verify-full");
    expect(decideSslMode(REMOTE, "verify-ca")).toBe("verify-full");
  });

  test("a remote host refuses require unless a private CA file is supplied", () => {
    expect(() => decideSslMode(REMOTE, "require")).toThrow(TlsPolicyError);
    expect(() => decideSslMode(REMOTE, "require", false)).toThrow(/PGSSLROOTCERT/);
    expect(decideSslMode(REMOTE, "require", true)).toBe("verify-full");
  });

  test("a remote host refuses disable, allow, prefer and unknown modes", () => {
    for (const mode of ["disable", "allow", "prefer", "no-verify", "x"]) {
      expect(() => decideSslMode(REMOTE, mode)).toThrow(TlsPolicyError);
    }
  });

  test("local hosts are left as the url says", () => {
    for (const host of ["db", "localhost", "127.0.0.1", "::1", "[::1]"]) {
      expect(isLocalHost(host)).toBe(true);
      expect(decideSslMode(host, null)).toBeNull();
      expect(decideSslMode(host, "disable")).toBe("disable");
    }
    expect(isLocalHost(REMOTE)).toBe(false);
  });
});

describe("connect applies the decision", () => {
  afterEach(closeAll);

  const url = (host: string, query = "") => ({
    DATABASE_URL_WEB_READER: `postgres://web_reader:pw@${host}:5432/postgres${query}`,
  });
  const ssl = (env: Record<string, string>) =>
    (connect("web_reader", env).sql.options as { ssl: unknown }).ssl;

  test("a remote url without sslmode pins an object that rejects an unverified certificate", () => {
    expect(ssl(url(REMOTE))).toEqual({ rejectUnauthorized: true, servername: REMOTE });
  });

  test("a remote url with sslmode=require is refused, and verify-ca becomes verify-full", () => {
    expect(() => connect("web_reader", url(REMOTE, "?sslmode=require"))).toThrow(TlsPolicyError);
    expect(ssl(url(REMOTE, "?sslmode=verify-ca"))).toEqual({
      rejectUnauthorized: true,
      servername: REMOTE,
    });
  });

  test("a local url with sslmode=require keeps it", () => {
    expect(ssl(url("db", "?sslmode=require"))).toBe("require");
  });

  test("a remote url with sslmode=disable or prefer is refused", () => {
    expect(() => connect("web_reader", url(REMOTE, "?sslmode=disable"))).toThrow(TlsPolicyError);
    expect(() => connect("web_reader", url(REMOTE, "?sslmode=prefer"))).toThrow(TlsPolicyError);
  });

  test("a host query parameter is refused by name", () => {
    expect(() => connect("web_reader", url(REMOTE, "?host=db"))).toThrow(/"host"/);
  });

  test("a local url stays plain", () => {
    expect(ssl(url("db"))).toBe(false);
  });
});

describe("decideSslMode messages", () => {
  test("an unknown mode is never echoed, a known one is named", () => {
    expect(() => decideSslMode(REMOTE, "require;password=Zq9")).toThrow(/an unknown sslmode/);
    try {
      decideSslMode(REMOTE, "require;password=Zq9");
    } catch (error) {
      expect((error as Error).message).not.toContain("Zq9");
    }
    expect(() => decideSslMode(REMOTE, "prefer")).toThrow(/sslmode=prefer/);
  });
});

describe("resolveTrust", () => {
  const dir = mkdtempSync(join(tmpdir(), "trust-"));
  const file = join(dir, "ca.crt");
  writeFileSync(file, "ca bytes");
  mkdirSync(join(dir, "folder"));
  symlinkSync(file, join(dir, "to-file"));
  symlinkSync(join(dir, "folder"), join(dir, "to-folder"));

  test("unset, empty and system mean the system roots", () => {
    for (const value of [undefined, "", "system"]) {
      expect(resolveTrust(value)).toEqual({ kind: "system", id: "system" });
    }
  });

  test("a regular file, or a symlink to one, is read once and identified by its sha256", () => {
    const sha = createHash("sha256").update("ca bytes").digest("hex");
    for (const path of [file, join(dir, "to-file")]) {
      const trust = resolveTrust(path);
      expect(trust.kind).toBe("file");
      expect(trust.id).toBe(sha);
      expect(trust.kind === "file" && trust.bytes.toString()).toBe("ca bytes");
    }
  });

  test("a missing path, a directory and a symlink to a directory are refused", () => {
    for (const path of [join(dir, "missing"), join(dir, "folder"), join(dir, "to-folder")]) {
      expect(() => resolveTrust(path)).toThrow(TlsPolicyError);
    }
  });

  test("a FIFO is refused without being opened", () => {
    const fifo = join(dir, "fifo");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    expect(() => resolveTrust(fifo)).toThrow(TlsPolicyError);
  });
});

describe("forbiddenParameter and misencodedPassword", () => {
  test("names the first routing or trust parameter, never its value", () => {
    const names = ["sslrootcert", "sslcert", "sslkey", "port", "host", "user", "password"];
    for (const name of names) {
      expect(forbiddenParameter(new URLSearchParams(`${name}=secretvalue`))).toBe(name);
      expect(forbiddenParameter(new URLSearchParams(`${name.toUpperCase()}=x`))).toBe(name);
    }
    expect(
      forbiddenParameter(new URLSearchParams("sslmode=require&application_name=a")),
    ).toBeNull();
  });

  test("an unencoded password is spotted, an encoded one is not", () => {
    const bad = [
      "postgres://u:Pw@x/y?z#w:v%u@host:5432/db",
      "postgres://UsrX:7004/Pw@host:5432/db",
      "postgres://:pw@host/db",
      "postgres://u:pw@host/db#frag",
    ];
    for (const url of bad) expect(misencodedPassword(url, new URL(url))).toBe(true);
    const good = "postgres://u:Pw%40x%2Fy%3Fz%23w@host:5432/db?sslmode=require";
    expect(misencodedPassword(good, new URL(good))).toBe(false);
    const noUser = "postgres://host:5432/db";
    expect(misencodedPassword(noUser, new URL(noUser))).toBe(false);
  });
});
