import { describe, expect, test } from "bun:test";
import {
  contentSecurityPolicy,
  createNonce,
  hasDuplicateHost,
  isPreviewPath,
  judgeRequest,
  previewPolicy,
  previewRequestAllowed,
  returnPath,
  SECURITY_HEADERS,
  securityHeaders,
} from "./request-guard.ts";

const ok = { allowed: true } as const;

describe("judgeRequest", () => {
  test("GET and HEAD need only the admin.localhost Host with the admin port", () => {
    expect(judgeRequest("GET", "admin.localhost:4100", null)).toEqual(ok);
    expect(judgeRequest("HEAD", "admin.localhost:4100", null)).toEqual(ok);
  });
  test("the loopback address and plain localhost are refused so the cookie has one name", () => {
    for (const host of ["127.0.0.1:4100", "localhost:4100", "other.localhost:4100"]) {
      expect(judgeRequest("GET", host, null).allowed).toBe(false);
    }
  });
  test("rejects every other Host", () => {
    for (const host of [
      "evil.example:4100",
      "admin.localhost",
      "admin.localhost:4101",
      "[::1]:4100",
      "",
      null,
    ]) {
      expect(judgeRequest("GET", host, null).allowed).toBe(false);
    }
  });
  test("a write needs an Origin equal to http:// plus the Host", () => {
    expect(judgeRequest("POST", "admin.localhost:4100", "http://admin.localhost:4100")).toEqual(ok);
  });
  test("a write with a missing, foreign, null or mismatched Origin is refused", () => {
    for (const origin of [
      null,
      "http://evil.example",
      "null",
      "http://127.0.0.1:4100",
      "https://admin.localhost:4100",
    ]) {
      expect(judgeRequest("POST", "admin.localhost:4100", origin).allowed).toBe(false);
    }
  });
  test("PUT, PATCH, DELETE and OPTIONS count as writes", () => {
    for (const method of ["PUT", "PATCH", "DELETE", "OPTIONS", "post"]) {
      expect(judgeRequest(method, "admin.localhost:4100", null).allowed).toBe(false);
    }
  });
  test("a bad Host loses even with a matching Origin", () => {
    expect(judgeRequest("POST", "evil.example:4100", "http://evil.example:4100").allowed).toBe(
      false,
    );
  });
});

const NONCE = "q83vASNFZ4mrze8BI0VniQ==";

describe("contentSecurityPolicy", () => {
  test("a production build gets exactly this policy", () => {
    expect(contentSecurityPolicy(NONCE, false).split("; ")).toEqual([
      "default-src 'none'",
      "frame-src http://admin.localhost:4100/preview/",
      `script-src 'self' 'nonce-${NONCE}'`,
      "style-src 'self'",
      "style-src-attr 'unsafe-inline'",
      "img-src 'self'",
      "font-src 'self'",
      "connect-src 'self'",
      "form-action 'self'",
      "base-uri 'none'",
      "object-src 'none'",
      "frame-ancestors 'none'",
    ]);
  });

  test("development alone adds eval and style elements", () => {
    const policy = contentSecurityPolicy(NONCE, true).split("; ");
    expect(policy).toContain(`script-src 'self' 'nonce-${NONCE}' 'unsafe-eval'`);
    expect(policy).toContain("style-src 'self' 'unsafe-inline'");
  });

  test.each(["", "abc", "a b c d e f g h i j k l", `${NONCE}'; script-src *`, `${NONCE}\r\nx: 1`])(
    "refuses a nonce that is not base64 of 16 bytes: %j",
    (nonce) => {
      expect(() => contentSecurityPolicy(nonce, false)).toThrow();
    },
  );

  test("two nonces differ and each builds a policy", () => {
    const [first, second] = [createNonce(), createNonce()];
    expect(first).not.toBe(second);
    expect(contentSecurityPolicy(first, false)).toContain(`'nonce-${first}'`);
    expect(contentSecurityPolicy(second, false)).toContain(`'nonce-${second}'`);
  });
});

describe("securityHeaders", () => {
  test("keeps every fixed header beside the policy", () => {
    expect(securityHeaders(NONCE, false)).toEqual({
      ...SECURITY_HEADERS,
      "Content-Security-Policy": contentSecurityPolicy(NONCE, false),
    });
    expect(SECURITY_HEADERS["X-Frame-Options"]).toBe("DENY");
    expect(SECURITY_HEADERS["Cache-Control"]).toBe("no-store");
  });
});

describe("SECURITY_HEADERS", () => {
  test("Referrer-Policy is same-origin so a native form POST carries its Origin", () => {
    expect(SECURITY_HEADERS["Referrer-Policy"]).toBe("same-origin");
  });
});

describe("returnPath", () => {
  test("keeps the path and query of a same-origin Referer", () => {
    expect(returnPath("http://admin.localhost:4100/writing?a=1", "admin.localhost:4100")).toBe(
      "/writing?a=1",
    );
  });
  test("falls back to the index for a foreign, missing or malformed Referer", () => {
    expect(returnPath("http://evil.example/x", "admin.localhost:4100")).toBe("/");
    expect(returnPath(null, "admin.localhost:4100")).toBe("/");
    expect(returnPath("::::", "admin.localhost:4100")).toBe("/");
  });
  test("never returns a protocol-relative path", () => {
    expect(returnPath("http://admin.localhost:4100//evil.example/x", "admin.localhost:4100")).toBe(
      "/",
    );
  });
});

describe("hasDuplicateHost", () => {
  test("is true when the raw headers carry Host twice, in any case", () => {
    expect(hasDuplicateHost(["Host", "a", "Accept", "*/*", "host", "b"])).toBe(true);
    expect(hasDuplicateHost(["HOST", "a", "Host", "a"])).toBe(true);
  });
  test("is false for one Host and for values that merely read host", () => {
    expect(hasDuplicateHost(["Host", "a", "X-Forwarded-Host", "b"])).toBe(false);
    expect(hasDuplicateHost(["Accept", "host", "Host", "host"])).toBe(false);
    expect(hasDuplicateHost([])).toBe(false);
  });
});

describe("the preview's policy", () => {
  test("lets only the dashboard frame it and reaches nothing", () => {
    expect(previewPolicy(NONCE, false).split("; ")).toEqual([
      "default-src 'none'",
      `script-src 'self' 'nonce-${NONCE}'`,
      `style-src 'self' 'nonce-${NONCE}'`,
      "style-src-attr 'unsafe-inline'",
      "img-src 'self'",
      "font-src 'self'",
      "connect-src 'none'",
      "form-action 'none'",
      "base-uri 'none'",
      "object-src 'none'",
      "frame-ancestors 'self'",
    ]);
  });

  test("is chosen only for addresses under /preview/", () => {
    expect(isPreviewPath("/preview/changes")).toBe(true);
    expect(isPreviewPath("/preview/live/writing")).toBe(true);
    for (const path of ["/", "/preview", "/previews/x", "/PREVIEW/live", "/writing"]) {
      expect([path, isPreviewPath(path)]).toEqual([path, false]);
    }
  });

  test("answers a read from the dashboard's own frame and nothing else", () => {
    expect(previewRequestAllowed("GET", "iframe", "same-origin")).toBe(true);
    expect(previewRequestAllowed("HEAD", null, null)).toBe(true);
    expect(previewRequestAllowed("GET", "document", "none")).toBe(false);
    expect(previewRequestAllowed("GET", "iframe", "cross-site")).toBe(false);
    expect(previewRequestAllowed("GET", "iframe", "same-site")).toBe(false);
    expect(previewRequestAllowed("GET", "empty", "same-origin")).toBe(false);
    expect(previewRequestAllowed("POST", "iframe", "same-origin")).toBe(false);
  });
});
