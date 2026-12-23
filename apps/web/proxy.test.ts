import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { NextRequest } from "next/server";

const BASE = "http://localhost:3000";
const before = process.env.MYBLOG_WITHDRAWN;
let proxy: typeof import("./proxy").proxy;

beforeAll(async () => {
  process.env.MYBLOG_WITHDRAWN = JSON.stringify(["/writing/gone", "/writing/gone-before"]);
  ({ proxy } = await import("./proxy"));
});

afterAll(() => {
  if (before === undefined) delete process.env.MYBLOG_WITHDRAWN;
  else process.env.MYBLOG_WITHDRAWN = before;
});

const answer = (path: string) => proxy(new NextRequest(`${BASE}${path}`));

describe("proxy", () => {
  test("answers 410 with its own page and policy at every withdrawn address", async () => {
    for (const path of ["/writing/gone", "/writing/gone-before"]) {
      const response = answer(path);
      expect(response.status).toBe(410);
      expect(response.headers.get("x-robots-tag")).toBe("noindex");
      expect(response.headers.get("content-security-policy")).toBe(
        "default-src 'none'; style-src 'sha256-yAYd8jsFKmJMXGcrFAxA1LinT+SgA0jkH11s+Lbmo1o='; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      );
      const body = Buffer.from(await response.arrayBuffer());
      expect(createHash("sha256").update(body).digest("hex").slice(0, 16)).toBe("162f25c9232a7bb7");
    }
  });

  test("passes every other address on", () => {
    for (const path of [
      "/writing/kept",
      "/writing/Gone",
      "/writing/gone/",
      "/writing/gone/opengraph-image",
      "/gone",
    ]) {
      expect(answer(path).headers.get("x-middleware-next")).toBe("1");
    }
  });

  test("sends another spelling of a withdrawn address to the canonical one", () => {
    const response = answer("/writing/%67one?x=1");
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(`${BASE}/writing/gone?x=1`);
  });
});
