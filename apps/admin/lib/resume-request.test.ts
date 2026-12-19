import { describe, expect, test } from "bun:test";
import { judgeForm, SMALL_FORM_LIMIT, UPLOAD_LIMIT } from "./resume-request.ts";

const MULTI = "multipart/form-data; boundary=x";
const URLENC = "application/x-www-form-urlencoded";

describe("judgeForm", () => {
  test("accepts a multipart upload within the limit and a short urlencoded action", () => {
    expect(judgeForm(MULTI, String(UPLOAD_LIMIT))).toEqual({ ok: true });
    expect(judgeForm(URLENC, "40")).toEqual({ ok: true });
  });
  test("refuses a body over the limit for its type", () => {
    expect(judgeForm(MULTI, String(UPLOAD_LIMIT + 1)).ok).toBe(false);
    expect(judgeForm(MULTI, "31457280").ok).toBe(false);
    expect(judgeForm(URLENC, String(SMALL_FORM_LIMIT + 1)).ok).toBe(false);
  });
  test("refuses a body with no declared length, as a chunked one is", () => {
    expect(judgeForm(MULTI, null)).toEqual({
      ok: false,
      reason: "the request does not declare its length",
    });
  });
  test("refuses a length that is not a plain number", () => {
    for (const bad of ["-1", "1e9", "0x10", "", "12 ", "99999999999999"]) {
      expect(judgeForm(MULTI, bad).ok).toBe(false);
    }
  });
  test("refuses other content types and a missing one", () => {
    for (const type of ["text/plain", "application/json", "", null]) {
      expect(judgeForm(type, "10")).toEqual({ ok: false, reason: "the request is not a form" });
    }
  });
});
