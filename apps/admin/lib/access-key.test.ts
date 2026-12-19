import { describe, expect, test } from "bun:test";
import {
  cookieValue,
  generateKey,
  judgeAccess,
  KEY_COOKIE_ATTRIBUTES,
  keyMatches,
} from "./access-key.ts";

const KEY = generateKey();

describe("generateKey", () => {
  test("is 32 random bytes in hex and differs each time", () => {
    expect(generateKey()).toMatch(/^[0-9a-f]{64}$/);
    expect(generateKey()).not.toBe(generateKey());
  });
});

describe("keyMatches", () => {
  test("accepts only the exact key", () => {
    expect(keyMatches(KEY, KEY)).toBe(true);
    expect(keyMatches(`${KEY}x`, KEY)).toBe(false);
    expect(keyMatches(KEY.slice(1), KEY)).toBe(false);
    expect(keyMatches("", KEY)).toBe(false);
    expect(keyMatches(null, KEY)).toBe(false);
    expect(keyMatches(undefined, KEY)).toBe(false);
  });
  test("never matches when the configured key is empty", () => {
    expect(keyMatches("", "")).toBe(false);
  });
});

describe("cookieValue", () => {
  test("finds one cookie among several", () => {
    expect(cookieValue(`a=1; admin_key=${KEY}; b=2`, "admin_key")).toBe(KEY);
  });
  test("ignores a cookie whose name only ends with the name", () => {
    expect(cookieValue("xadmin_key=1", "admin_key")).toBeNull();
    expect(cookieValue(null, "admin_key")).toBeNull();
    expect(cookieValue("", "admin_key")).toBeNull();
  });
});

describe("judgeAccess", () => {
  test("a valid cookie passes on any method", () => {
    expect(judgeAccess("POST", `admin_key=${KEY}`, null, KEY)).toBe("cookie");
    expect(judgeAccess("GET", `admin_key=${KEY}`, null, KEY)).toBe("cookie");
  });
  test("the right key in the query is exchanged on GET only", () => {
    expect(judgeAccess("GET", null, KEY, KEY)).toBe("exchange");
    expect(judgeAccess("POST", null, KEY, KEY)).toBe("deny");
    expect(judgeAccess("HEAD", null, KEY, KEY)).toBe("deny");
  });
  test("no cookie, a wrong cookie or a wrong key is denied", () => {
    expect(judgeAccess("GET", null, null, KEY)).toBe("deny");
    expect(judgeAccess("POST", "admin_key=wrong", null, KEY)).toBe("deny");
    expect(judgeAccess("GET", "admin_key=wrong", "wrong", KEY)).toBe("deny");
  });
  test("with no configured key everything is denied", () => {
    expect(judgeAccess("GET", "admin_key=", "", "")).toBe("deny");
  });
});

describe("KEY_COOKIE_ATTRIBUTES", () => {
  test("the cookie is host-only, HttpOnly, SameSite=Strict and Path=/", () => {
    const parts = KEY_COOKIE_ATTRIBUTES.split("; ").map((part) => part.toLowerCase());
    expect(parts).toEqual(["httponly", "samesite=strict", "path=/"]);
    expect(parts.some((part) => part.startsWith("domain"))).toBe(false);
  });
});
