import { rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { networkInterfaces } from "node:os";
import { expect, test } from "@playwright/test";
import { TARGET_FILE } from "../playwright.config.ts";

test.beforeEach(() => {
  writeFileSync(TARGET_FILE, "local\n");
});

test.afterAll(() => {
  rmSync(TARGET_FILE, { force: true });
});

function rawRequest(host: string, method = "GET"): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port: 4100, path: "/", method, headers: { Host: host } },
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
  expect(headers["referrer-policy"]).toBe("no-referrer");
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

test("the app is unreachable on a non-loopback address", async () => {
  const external = Object.values(networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal);
  test.skip(!external, "no non-loopback interface in this environment");
  const reach = (host: string) =>
    new Promise<string>((resolve) => {
      const req = httpRequest({ host, port: 4100, path: "/", timeout: 3000 }, (res) => {
        res.resume();
        resolve(`status ${res.statusCode}`);
      });
      req.on("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? "error"));
      req.on("timeout", () => {
        req.destroy();
        resolve("timeout");
      });
      req.end();
    });
  expect(await reach(external?.address ?? "")).toBe("ECONNREFUSED");
});
