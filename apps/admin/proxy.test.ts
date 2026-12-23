import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { KEY_COOKIE, KEY_ENV } from "./lib/access-key.ts";
import { proxy } from "./proxy.ts";

const KEY = "a".repeat(64);
const before = process.env[KEY_ENV];

beforeAll(() => {
  process.env[KEY_ENV] = KEY;
});

afterAll(() => {
  if (before === undefined) delete process.env[KEY_ENV];
  else process.env[KEY_ENV] = before;
});

function ask(headers: Record<string, string> = {}, path = "/") {
  return proxy(
    new NextRequest(`http://admin.localhost:4100${path}`, {
      headers: { host: "admin.localhost:4100", cookie: `${KEY_COOKIE}=${KEY}`, ...headers },
    }),
  );
}

const policyOf = (response: Response) => response.headers.get("content-security-policy") ?? "";
const nonceOf = (response: Response) => /'nonce-([^']+)'/.exec(policyOf(response))?.[1];

describe("proxy policy", () => {
  test("every request gets its own nonce", () => {
    const nonces = [nonceOf(ask()), nonceOf(ask())];
    expect(nonces[0]).toBeTruthy();
    expect(nonces[0]).not.toBe(nonces[1]);
  });

  test("the renderer is handed the same policy the browser gets", () => {
    const response = ask();
    expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(
      policyOf(response),
    );
  });

  test("nothing in the policy comes from the request", () => {
    const forged = "default-src *; script-src 'nonce-Zm9yZ2VkZm9yZ2VkZm9yZw=='";
    const response = ask(
      {
        "content-security-policy": forged,
        "content-security-policy-report-only": forged,
        "x-nonce": "Zm9yZ2VkZm9yZ2VkZm9yZw==",
      },
      "/?x=';script-src%20*",
    );
    const fixed = (value: string) => value.replace(/'nonce-[^']+'/, "'nonce-N'");
    expect(fixed(policyOf(response))).toBe(fixed(policyOf(ask())));
    expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(
      policyOf(response),
    );
  });

  test.each([
    ["a bad host", { host: "evil.example" }, 403],
    ["no key", { cookie: "" }, 403],
  ])("%s is refused with the policy", (_name, headers, status) => {
    const response = ask(headers);
    expect(response.status).toBe(status);
    expect(policyOf(response)).toStartWith("default-src 'none'; ");
  });
});

describe("proxy preview", () => {
  const framed = { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin" };
  const page = "/preview/changes/writing";

  test("its own frame gets the preview policy", () => {
    const response = ask(framed, page);
    expect(response.status).toBe(200);
    expect(policyOf(response)).toContain("frame-ancestors 'self'");
    expect(response.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(
      policyOf(response),
    );
  });

  test.each([
    ["no key", { ...framed, cookie: "" }, page],
    ["the key only in the address", { ...framed, cookie: "" }, `${page}?key=${KEY}`],
    ["another host", { ...framed, host: "evil.example" }, page],
    ["a tab of its own", { "sec-fetch-dest": "document" }, page],
    ["another site's frame", { ...framed, "sec-fetch-site": "cross-site" }, page],
  ])("refuses %s", (_name, headers, path) => {
    const response = ask(headers, path);
    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  test("every other address still refuses to be framed", () => {
    expect(policyOf(ask(framed))).toContain("frame-ancestors 'none'");
    expect(ask(framed).headers.get("x-frame-options")).toBe("DENY");
  });
});
