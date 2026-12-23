import { describe, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import { parseAddress, roleUrl } from "./hosted.ts";
import { SUPABASE_ROOT_CA } from "./supabase-ca.ts";

const REF = "abcdefghijklmnopqrst";
const HOST = "aws-0-eu-west-1.pooler.supabase.com";
const PASSWORD = "Made-up-password-1";
const good = `postgresql://postgres.${REF}:${PASSWORD}@${HOST}:5432/postgres`;

describe("the shipped root", () => {
  test("is the Supabase root that was checked, and no other", () => {
    const certificate = new X509Certificate(SUPABASE_ROOT_CA);
    expect(certificate.fingerprint256.replaceAll(":", "").toLowerCase()).toBe(
      "807025ad50d4ed219d2c9c7d299c004f824eb00cf7f65afef607d07b72e6cafa",
    );
  });
});

describe("the session pooler address", () => {
  test("is read into its parts", () => {
    expect(parseAddress(`  ${good}\n`)).toEqual({
      ok: true,
      address: { host: HOST, ref: REF, password: PASSWORD },
    });
  });

  test("keeps a percent-encoded password as the password", () => {
    const read = parseAddress(good.replace(PASSWORD, "a%40b%23c"));
    expect(read.ok && read.address.password).toBe("a@b#c");
  });

  test.each([
    [
      "the direct host",
      `postgresql://postgres:${PASSWORD}@db.${REF}.supabase.co:5432/postgres`,
      "Session pooler",
    ],
    ["the transaction port", good.replace(":5432", ":6543"), "6543"],
    ["a user with no project", good.replace(`.${REF}:`, ":"), "postgres.<project ref>"],
    ["our own role", good.replace("postgres.", "web_reader."), "postgres.<project ref>"],
    ["the unfilled password", good.replace(PASSWORD, "[YOUR-PASSWORD]"), "[YOUR-PASSWORD]"],
    ["no password", good.replace(`:${PASSWORD}`, ""), "password"],
    ["a local host", good.replace(HOST, "localhost"), "this computer"],
    ["a private address", good.replace(HOST, "192.168.1.4"), "this computer"],
    ["a look-alike host", good.replace(HOST, "pooler.supabase.com.example.org"), "pooler"],
    ["extra parameters", `${good}?sslmode=disable`, "after the database name"],
    ["another database", good.replace(/\/postgres$/, "/other"), "/postgres"],
    ["another scheme", good.replace("postgresql", "https"), "postgresql://"],
    ["an unencoded password", good.replace(PASSWORD, "a#b"), "encoded"],
    ["not an address", "hello", "postgresql://"],
  ])("refuses %s with a plain sentence that repeats nothing", (_name, raw, words) => {
    const read = parseAddress(raw);
    expect(read.ok).toBe(false);
    const reason = read.ok ? "" : read.reason;
    expect(reason).toContain(words);
    expect(reason).not.toContain(PASSWORD);
    expect(reason).not.toContain(REF);
  });

  test("builds a role's address through the same pooler", () => {
    const address = { host: HOST, ref: REF, password: PASSWORD };
    expect(roleUrl(address, "web_reader", "secretsecret", 6543)).toBe(
      `postgres://web_reader.${REF}:secretsecret@${HOST}:6543/postgres`,
    );
    expect(roleUrl(address, "postgres", "a@b")).toBe(
      `postgres://postgres.${REF}:a%40b@${HOST}:5432/postgres`,
    );
  });
});
