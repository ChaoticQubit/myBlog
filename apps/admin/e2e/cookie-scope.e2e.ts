import { createServer, type Server } from "node:http";
import { expect, test } from "@playwright/test";
import { ADMIN_KEY } from "../playwright.config.ts";

const OTHER_PORT = 8377;
const ADMIN = "http://admin.localhost:4100";

test("the key opens the admin at admin.localhost and sets a host-only cookie", async ({
  browser,
}) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  const response = await page.goto(`${ADMIN}/?key=${ADMIN_KEY}`);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
  const cookie = (await context.cookies()).find((c) => c.name === "admin_key");
  expect(cookie).toMatchObject({
    domain: "admin.localhost",
    path: "/",
    httpOnly: true,
    sameSite: "Strict",
  });
  await context.close();
});

test("the loopback address and plain localhost get 403 even with the key", async ({ page }) => {
  for (const host of ["127.0.0.1:4100", "localhost:4100"]) {
    const response = await page.goto(`http://${host}/?key=${ADMIN_KEY}`);
    expect(response?.status()).toBe(403);
  }
});

test.describe("a page on another port", () => {
  let server: Server;
  const seen: { host: string; cookie: string | undefined }[] = [];

  test.beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push({ host: req.headers.host ?? "", cookie: req.headers.cookie });
      res.setHeader("Content-Type", "text/html");
      res.end("<!doctype html><title>other</title>");
    });
    await new Promise<void>((done) => server.listen(OTHER_PORT, "0.0.0.0", done));
  });

  test.afterAll(async () => {
    await new Promise<void>((done) => server.close(() => done()));
  });

  test.beforeEach(() => {
    seen.length = 0;
  });

  test("never receives the admin key cookie on another loopback address or name", async ({
    page,
    context,
  }) => {
    await page.goto(`${ADMIN}/`);
    expect((await context.cookies()).some((c) => c.name === "admin_key")).toBe(true);
    for (const host of ["127.0.0.1", "localhost", "other.localhost"]) {
      await page.goto(`http://${host}:${OTHER_PORT}/`);
      await expect(page).toHaveTitle("other");
    }
    expect(seen.map((s) => s.host)).toEqual([
      `127.0.0.1:${OTHER_PORT}`,
      `localhost:${OTHER_PORT}`,
      `other.localhost:${OTHER_PORT}`,
    ]);
    for (const request of seen) expect(request.cookie).toBeUndefined();
  });

  test("the capture server does see a cookie that is sent: cookies ignore ports", async ({
    page,
  }) => {
    await page.goto(`http://admin.localhost:${OTHER_PORT}/`);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.cookie).toContain("admin_key=");
  });
});
