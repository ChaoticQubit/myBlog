import { afterEach, describe, expect, test } from "bun:test";
import { closeAll, connect } from "./client.ts";
import { decideSslMode, isLocalHost, TlsPolicyError } from "./tls.ts";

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

  test("a remote url without sslmode verifies the certificate", () => {
    expect(ssl(url(REMOTE))).toBe("verify-full");
  });

  test("a remote url with sslmode=require is refused, and verify-ca becomes verify-full", () => {
    expect(() => connect("web_reader", url(REMOTE, "?sslmode=require"))).toThrow(TlsPolicyError);
    expect(ssl(url(REMOTE, "?sslmode=verify-ca"))).toBe("verify-full");
  });

  test("a local url with sslmode=require keeps it", () => {
    expect(ssl(url("db", "?sslmode=require"))).toBe("require");
  });

  test("a remote url with sslmode=disable or prefer is refused", () => {
    expect(() => connect("web_reader", url(REMOTE, "?sslmode=disable"))).toThrow(TlsPolicyError);
    expect(() => connect("web_reader", url(REMOTE, "?sslmode=prefer"))).toThrow(TlsPolicyError);
  });

  test("a host query parameter cannot redirect the connection", () => {
    const env = url(REMOTE, "?host=db");
    const options = connect("web_reader", env).sql.options as { host: string[]; ssl: unknown };
    expect(options.host).toEqual([REMOTE]);
    expect(options.ssl).toBe("verify-full");
  });

  test("a local url stays plain", () => {
    expect(ssl(url("db"))).toBe(false);
  });
});
