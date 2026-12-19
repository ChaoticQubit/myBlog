import { expect, test } from "./fixtures";

const POLICY = "default-src 'none'; frame-ancestors 'none'";

test.describe("/api/search", () => {
  test("a missing, oversized or malformed request is a JSON 400 under a no-content policy", async ({
    request,
  }) => {
    const cases = [
      ["/api/search", "bad_query"],
      ["/api/search?q=", "bad_query"],
      [`/api/search?q=${"a".repeat(201)}`, "query_too_long"],
      ["/api/search?q=a&cursor=7", "bad_cursor"],
      ["/api/search?q=a&cursor=-10", "bad_cursor"],
    ] as const;
    for (const [path, error] of cases) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(400);
      expect(response.headers()["content-type"]).toBe("application/json; charset=utf-8");
      expect(response.headers()["content-security-policy"]).toBe(POLICY);
      expect(response.headers()["x-content-type-options"]).toBe("nosniff");
      expect(response.headers()["cache-control"]).toBe("no-store");
      expect(await response.json()).toEqual({ error });
    }
  });

  test("without a database the answer is a bare JSON 503, never a page or a stack", async ({
    request,
  }) => {
    const response = await request.get("/api/search?q=troupekit");
    expect(response.status()).toBe(503);
    expect(response.headers()["content-type"]).toContain("application/json");
    expect(response.headers()["content-security-policy"]).toBe(POLICY);
    expect(await response.text()).toBe('{"error":"unavailable"}');
  });

  test("only GET is allowed", async ({ request }) => {
    const response = await request.post("/api/search?q=a", { data: {} });
    expect(response.status()).toBe(405);
  });

  test("the ordinary 404 page keeps its own policy, apart from the API route", async ({
    request,
  }) => {
    const response = await request.get("/api/nope");
    expect(response.status()).toBe(404);
    const policy = response.headers()["content-security-policy"] ?? "";
    expect(policy).toContain("script-src 'self'");
    expect(policy).not.toBe(POLICY);
  });
});
