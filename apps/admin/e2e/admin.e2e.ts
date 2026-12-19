import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { expect, test } from "@playwright/test";
import { ADMIN_KEY, TARGET_FILE } from "../playwright.config.ts";

test.beforeEach(() => {
  writeFileSync(TARGET_FILE, "local\n");
});

test.afterAll(() => {
  rmSync(TARGET_FILE, { force: true });
});

function rawRequest(
  host: string,
  method = "GET",
  path = "/",
  headers: Record<string, string> = {},
  authed = true,
): Promise<number> {
  const cookie = authed ? { Cookie: `admin_key=${ADMIN_KEY}` } : {};
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: 4100,
        path,
        method,
        headers: { Host: host, ...cookie, ...headers },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("a GET with a good Host answers 200 with the security headers", async ({ request }) => {
  const res = await request.get("/");
  expect(res.status()).toBe(200);
  const headers = res.headers();
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["referrer-policy"]).toBe("same-origin");
  expect(headers["cache-control"]).toContain("no-store");
  expect(headers["access-control-allow-origin"]).toBeUndefined();
});

test("localhost with the port is also accepted", async () => {
  expect(await rawRequest("localhost:4100")).toBe(200);
});

test("a foreign Host gets 403", async () => {
  expect(await rawRequest("evil.example:4100")).toBe(403);
  expect(await rawRequest("127.0.0.1")).toBe(403);
  expect(await rawRequest("127.0.0.1:4101")).toBe(403);
});

test("a POST with a foreign Origin gets 403", async ({ request }) => {
  const res = await request.post("/", { headers: { Origin: "http://evil.example" } });
  expect(res.status()).toBe(403);
  expect(res.headers()["x-frame-options"]).toBe("DENY");
});

test("a POST with no Origin gets 403", async ({ request }) => {
  const res = await request.post("/");
  expect(res.status()).toBe(403);
});

test("a POST with the matching Origin passes the proxy", async ({ request }) => {
  const res = await request.post("/", { headers: { Origin: "http://127.0.0.1:4100" } });
  expect(res.status()).not.toBe(403);
});

test("the index links every section and unbuilt ones say so", async ({ page }) => {
  await page.goto("/");
  for (const label of [
    "Writing",
    "Projects",
    "Shelf",
    "Profile",
    "Résumé",
    "Unfinished",
    "Persona",
    "Health",
  ]) {
    await expect(page.getByRole("main").getByRole("link", { name: label })).toBeVisible();
  }
  await page.goto("/writing");
  await expect(page.getByText("Not built yet")).toBeVisible();
  expect((await page.request.get("/nope")).status()).toBe(404);
});

test("the PRODUCTION banner shows only in prod mode", async ({ page }) => {
  await page.goto("/writing");
  await expect(page.getByRole("status")).toHaveCount(0);

  await page.getByRole("button", { name: "Switch to prod" }).click();
  await expect(page.getByRole("status")).toContainText("PRODUCTION");
  await page.goto("/health");
  await expect(page.getByRole("status")).toContainText("PRODUCTION");

  for (const theme of ["dark", "light"]) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    await expect(page.getByRole("status")).toBeInViewport();
    const colors = await page.getByRole("status").evaluate((el) => ({
      bg: getComputedStyle(el).backgroundColor,
      fg: getComputedStyle(el).color,
    }));
    expect(colors).toEqual({ bg: "rgb(176, 0, 32)", fg: "rgb(255, 255, 255)" });
  }

  await page.getByRole("button", { name: "Switch to local" }).click();
  await expect(page.getByRole("status")).toHaveCount(0);
});

test("the app answers 403 on a non-loopback address, which is where compose binds it", async () => {
  const external = Object.values(networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal);
  test.skip(!external, "no non-loopback interface in this environment");
  const address = external?.address ?? "";
  const status = (host: string) =>
    new Promise<number>((resolve, reject) => {
      const req = httpRequest({
        host: address,
        port: 4100,
        path: "/",
        headers: { Host: host, Cookie: `admin_key=${ADMIN_KEY}` },
      });
      req.on("response", (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });
  expect(await status(`${address}:4100`)).toBe(403);
});

test("dev-server endpoints are 403 or 404 behind a foreign Host", async () => {
  const foreign = "evil.example:4100";
  const cases: [string, string][] = [
    ["GET", "/__nextjs_source-map?filename=x"],
    ["GET", "/__nextjs_server_status"],
    ["GET", "/__nextjs_attach-nodejs-inspector"],
    ["POST", "/__nextjs_restart_dev"],
    ["POST", "/_next/mcp"],
    ["GET", "/_next/mcp"],
  ];
  for (const [method, path] of cases) {
    expect([403, 404]).toContain(await rawRequest(foreign, method, path));
  }
});

test("dev-server endpoints are 403 or 404 behind the good Host too", async () => {
  const cases: [string, string, Record<string, string>][] = [
    ["GET", "/__nextjs_source-map?filename=x", {}],
    ["GET", "/__nextjs_attach-nodejs-inspector", {}],
    ["POST", "/__nextjs_restart_dev", { Origin: "http://127.0.0.1:4100" }],
    ["POST", "/_next/mcp", { Origin: "http://127.0.0.1:4100" }],
  ];
  for (const [method, path, headers] of cases) {
    expect(await rawRequest("127.0.0.1:4100", method, path, headers)).toBe(404);
  }
});

test("a request with two Host headers gets 400", async () => {
  const reply = await new Promise<string>((resolve, reject) => {
    const socket = connect(4100, "127.0.0.1", () => {
      socket.write(
        `GET / HTTP/1.1\r\nHost: 127.0.0.1:4100\r\nHost: evil.example:4100\r\nCookie: admin_key=${ADMIN_KEY}\r\nConnection: close\r\n\r\n`,
      );
    });
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("close", () => resolve(data));
    socket.on("error", reject);
  });
  expect(reply.split("\r\n")[0]).toBe("HTTP/1.1 400 Bad Request");
  expect(reply.toLowerCase()).toContain("x-frame-options: deny");
});

test("an Origin of null is refused", async () => {
  expect(await rawRequest("127.0.0.1:4100", "POST", "/target", { Origin: "null" })).toBe(403);
});

test.describe("a plain form POST without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  for (const origin of ["http://127.0.0.1:4100", "http://localhost:4100"]) {
    test(`switches the target from ${origin}`, async ({ page }) => {
      await page.goto(`${origin}/writing`);
      await page.getByRole("button", { name: "Switch to prod" }).click();
      await expect(page.getByRole("status")).toContainText("PRODUCTION");
      expect(page.url()).toBe(`${origin}/writing`);
      expect(readFileSync(TARGET_FILE, "utf8").trim()).toBe("prod");
      await page.getByRole("button", { name: "Switch to local" }).click();
      await expect(page.getByRole("status")).toHaveCount(0);
      expect(readFileSync(TARGET_FILE, "utf8").trim()).toBe("local");
    });
  }
});

test("a tab opened on local shows the banner after the target flips and it navigates client-side", async ({
  context,
}) => {
  const tabA = await context.newPage();
  const tabB = await context.newPage();
  await tabA.goto("/");
  await expect(tabA.getByRole("status")).toHaveCount(0);
  await tabA.evaluate(() => {
    (window as unknown as { marker: number }).marker = 1;
  });

  await tabB.goto("/");
  await tabB.getByRole("button", { name: "Switch to prod" }).click();
  await expect(tabB.getByRole("status")).toContainText("PRODUCTION");

  await tabA.getByRole("main").getByRole("link", { name: "Writing" }).click();
  await expect(tabA.getByRole("heading", { name: "Writing" })).toBeVisible();
  expect(await tabA.evaluate(() => (window as unknown as { marker?: number }).marker)).toBe(1);
  await expect(tabA.getByRole("status")).toContainText("PRODUCTION");
  await expect(tabA.getByText("Target: prod")).toBeVisible();
  await expect(tabA.getByRole("button", { name: "Switch to local" })).toBeVisible();
});

test("a stale tab's write is refused with 409 and the target stays put", async ({
  context,
  request,
}) => {
  const tabA = await context.newPage();
  const tabB = await context.newPage();
  await tabA.goto("/");
  await tabB.goto("/");
  await tabB.getByRole("button", { name: "Switch to prod" }).click();
  await expect(tabB.getByRole("status")).toContainText("PRODUCTION");

  const stale = await request.post("/target", {
    headers: { Origin: "http://127.0.0.1:4100" },
    form: { target: "local", displayedTarget: "local" },
  });
  expect(stale.status()).toBe(409);
  expect(readFileSync(TARGET_FILE, "utf8").trim()).toBe("prod");

  const missing = await request.post("/target", {
    headers: { Origin: "http://127.0.0.1:4100" },
    form: { target: "local" },
  });
  expect(missing.status()).toBe(400);

  const [response] = await Promise.all([
    tabA.waitForResponse((r) => r.url().endsWith("/target")),
    tabA.getByRole("button", { name: "Switch to prod" }).click(),
  ]);
  expect(response.status()).toBe(409);
  expect(readFileSync(TARGET_FILE, "utf8").trim()).toBe("prod");
});

test.describe("the access key", () => {
  const forged = { Origin: "http://127.0.0.1:4100" };
  const host = "127.0.0.1:4100";

  test("a request with forged Host and Origin but no cookie is refused", async () => {
    expect(await rawRequest(host, "GET", "/", forged, false)).toBe(403);
    expect(await rawRequest(host, "POST", "/target", forged, false)).toBe(403);
    expect(readFileSync(TARGET_FILE, "utf8").trim()).toBe("local");
  });

  test("a wrong cookie is refused", async () => {
    expect(
      await rawRequest(host, "POST", "/target", { ...forged, Cookie: "admin_key=wrong" }, false),
    ).toBe(403);
  });

  test("a wrong key in the query is refused and sets no cookie", async () => {
    const res = await fetchNoFollow(`/?key=${"0".repeat(64)}`);
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  test("the right key sets an HttpOnly SameSite=Strict session cookie and redirects without it", async () => {
    const res = await fetchNoFollow(`/writing?x=1&key=${ADMIN_KEY}`);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://127.0.0.1:4100/writing?x=1");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toBe(`admin_key=${ADMIN_KEY}; HttpOnly; SameSite=Strict; Path=/`);
    expect(cookie.toLowerCase()).not.toContain("max-age");
    expect(cookie.toLowerCase()).not.toContain("expires");
  });

  test("the key is never in a body or header except Set-Cookie", async () => {
    const exchange = await fetchNoFollow(`/?key=${ADMIN_KEY}`);
    const responses = [
      exchange,
      await fetchNoFollow("/", true),
      await fetchNoFollow("/writing", true),
      await fetchNoFollow("/nope", true),
      await fetchNoFollow("/"),
    ];
    for (const res of responses) {
      expect(await res.text()).not.toContain(ADMIN_KEY);
      for (const [name, value] of res.headers) {
        if (name.toLowerCase() !== "set-cookie") expect(value).not.toContain(ADMIN_KEY);
      }
    }
  });

  test("a browser given the key once keeps working without it", async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    expect((await page.goto("/"))?.status()).toBe(403);
    await page.goto(`/?key=${ADMIN_KEY}`);
    expect(page.url()).toBe("http://127.0.0.1:4100/");
    await expect(page.getByRole("heading", { name: "Admin" })).toBeVisible();
    const cookies = await context.cookies();
    expect(cookies.find((c) => c.name === "admin_key")).toMatchObject({
      httpOnly: true,
      sameSite: "Strict",
      expires: -1,
    });
    await context.close();
  });
});

async function fetchNoFollow(path: string, authed = false): Promise<Response> {
  return fetch(`http://127.0.0.1:4100${path}`, {
    redirect: "manual",
    headers: authed ? { Cookie: `admin_key=${ADMIN_KEY}` } : {},
  });
}

test.describe("an invalid target", () => {
  for (const bad of ["staging\n", "PROD\n", "local\nprod\n"]) {
    test(`${JSON.stringify(bad)} shows the error and a reset form instead of a 500`, async ({
      page,
      request,
    }) => {
      writeFileSync(TARGET_FILE, bad);
      const res = await page.goto("/writing");
      expect(res?.status()).toBe(200);
      await expect(page.getByRole("alert").filter({ hasText: "every write" })).toBeVisible();
      await expect(page.getByText("Not built yet")).toHaveCount(0);
      const refused = await request.post("/target", {
        headers: { Origin: "http://127.0.0.1:4100" },
        form: { target: "prod", displayedTarget: "invalid" },
      });
      expect(refused.status()).toBe(400);
      expect(readFileSync(TARGET_FILE, "utf8")).toBe(bad);
      await page.getByRole("button", { name: "Reset to local" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "every write" })).toHaveCount(0);
      await expect(page.getByText("Not built yet")).toBeVisible();
      expect(readFileSync(TARGET_FILE, "utf8").trim()).toBe("local");
    });
  }
});

test.describe("the projects screen", () => {
  test("renders inside the frame with the sync form built from the displayed target", async ({
    page,
  }) => {
    const res = await page.goto("/projects");
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
    await expect(
      page
        .getByRole("button", { name: "Sync public repositories" })
        .or(page.getByRole("alert").filter({ hasText: "database" })),
    ).toBeVisible();
  });

  for (const path of ["/projects/sync", "/projects/curate"]) {
    test(`${path} refuses a stale or missing displayed target`, async ({ request }) => {
      const origin = { Origin: "http://127.0.0.1:4100" };
      const stale = await request.post(path, {
        headers: origin,
        form: { displayedTarget: "prod", login: "fixture-owner", id: "1" },
      });
      expect(stale.status()).toBe(409);
      const missing = await request.post(path, {
        headers: origin,
        form: { login: "fixture-owner", id: "1" },
      });
      expect(missing.status()).toBe(400);
      const foreign = await request.post(path, {
        headers: { Origin: "http://evil.example" },
        form: { displayedTarget: "local", login: "fixture-owner", id: "1" },
      });
      expect(foreign.status()).toBe(403);
    });
  }
});
