import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./csp-watch.ts";

const DOWNLOAD = "Download everything";

test("the data tab is reached from Settings and has no accessibility problem", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("navigation", { name: "Settings tabs" }).getByText("Data").click();
  await expect(page.getByRole("button", { name: DOWNLOAD })).toBeVisible();
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations).toEqual([]);
});

test("the keyboard downloads everything as one archive", async ({ page }) => {
  await page.goto("/settings/data");
  await page.getByRole("button", { name: DOWNLOAD }).focus();
  const started = page.waitForEvent("download");
  await page.keyboard.press("Enter");
  const download = await started;
  expect(download.suggestedFilename()).toMatch(/^myblog-everything-\d{4}-\d\d-\d\d\.tar\.gz$/);
  const bytes = await readFile(await download.path());
  expect([...bytes.subarray(0, 2)]).toEqual([0x1f, 0x8b]);
});

test("the keyboard backs the database up and says when", async ({ page }) => {
  await page.goto("/settings/data");
  await page.getByRole("button", { name: "Back up now" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "The backup is made." })).toBeVisible();
  await expect(page.getByText("Last one:")).toBeVisible();
});

test("the earlier versions are one press away", async ({ page }) => {
  await page.goto("/settings/data");
  await page.getByRole("link", { name: "Choose an earlier version" }).click();
  await expect(page).toHaveURL(/\/live#earlier$/);
  await expect(page.getByRole("heading", { name: "Earlier versions" })).toBeInViewport();
});

for (const path of ["/settings/download", "/settings/backup"]) {
  test(`${path} refuses another site, another host and a visitor without the key`, async ({
    page,
    playwright,
  }) => {
    const headers = { Origin: "http://other.localhost:4100" };
    const foreign = await page.request.post(path, { headers, maxRedirects: 0 });
    expect(foreign.status()).toBe(403);
    const stranger = await playwright.request.newContext();
    const origin = "http://admin.localhost:4100";
    const keyless = await stranger.post(`http://127.0.0.1:4100${path}`, {
      headers: { Host: "admin.localhost:4100", Origin: origin },
      maxRedirects: 0,
    });
    expect(keyless.status()).toBe(403);
    const renamed = await stranger.post(`http://127.0.0.1:4100${path}`, {
      headers: { Host: "127.0.0.1:4100", Origin: "http://127.0.0.1:4100" },
      maxRedirects: 0,
    });
    expect(renamed.status()).toBe(403);
    await stranger.dispose();
  });
}
