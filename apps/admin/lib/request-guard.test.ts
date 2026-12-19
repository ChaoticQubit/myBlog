import { describe, expect, test } from "bun:test";
import { judgeRequest } from "./request-guard.ts";

const ok = { allowed: true } as const;

describe("judgeRequest", () => {
  test("GET and HEAD need only a loopback Host", () => {
    expect(judgeRequest("GET", "127.0.0.1:4100", null)).toEqual(ok);
    expect(judgeRequest("HEAD", "localhost:4100", null)).toEqual(ok);
  });
  test("rejects every other Host", () => {
    for (const host of [
      "evil.example:4100",
      "127.0.0.1",
      "127.0.0.1:4101",
      "[::1]:4100",
      "",
      null,
    ]) {
      expect(judgeRequest("GET", host, null).allowed).toBe(false);
    }
  });
  test("a write needs an Origin equal to http:// plus the Host", () => {
    expect(judgeRequest("POST", "127.0.0.1:4100", "http://127.0.0.1:4100")).toEqual(ok);
    expect(judgeRequest("POST", "localhost:4100", "http://localhost:4100")).toEqual(ok);
  });
  test("a write with a missing, foreign, null or mismatched Origin is refused", () => {
    for (const origin of [
      null,
      "http://evil.example",
      "null",
      "http://localhost:4100",
      "https://127.0.0.1:4100",
    ]) {
      expect(judgeRequest("POST", "127.0.0.1:4100", origin).allowed).toBe(false);
    }
  });
  test("PUT, PATCH, DELETE and OPTIONS count as writes", () => {
    for (const method of ["PUT", "PATCH", "DELETE", "OPTIONS", "post"]) {
      expect(judgeRequest(method, "127.0.0.1:4100", null).allowed).toBe(false);
    }
  });
  test("a bad Host loses even with a matching Origin", () => {
    expect(judgeRequest("POST", "evil.example:4100", "http://evil.example:4100").allowed).toBe(
      false,
    );
  });
});
