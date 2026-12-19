import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { CONTENT_ROOT, TARGET_FILE } from "../playwright.config.ts";

const DIR = join(CONTENT_ROOT, "content", "unfinished");
const FILE = join(DIR, "sample-created-idea.md");

test.beforeEach(() => {
  writeFileSync(TARGET_FILE, "local\n");
  rmSync(CONTENT_ROOT, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
});

test.afterAll(() => {
  rmSync(CONTENT_ROOT, { recursive: true, force: true });
  rmSync(TARGET_FILE, { force: true });
});

async function fillAndCreate(page: import("@playwright/test").Page): Promise<void> {
  await page.goto("/unfinished");
  await page.getByText("New entry", { exact: true }).click();
  await page.getByLabel("Title", { exact: true }).fill("Sample created idea");
  await page.getByLabel("Question", { exact: true }).fill("Sample: does it work?");
  await page.getByLabel("Body", { exact: true }).fill("Sample body.");
}

test("creates a hidden entry and lists it unpublished", async ({ page }) => {
  await fillAndCreate(page);
  await page.getByRole("button", { name: "Create entry" }).click();
  const card = page.getByRole("article", { name: "sample-created-idea" });
  await expect(card).toContainText("Hidden");
  expect(readFileSync(FILE, "utf8")).toContain("published: false");
});

test("a second create of the same title is refused and the file is kept", async ({ page }) => {
  await fillAndCreate(page);
  await page.getByRole("button", { name: "Create entry" }).click();
  await expect(page.getByRole("article", { name: "sample-created-idea" })).toBeVisible();
  const before = readFileSync(FILE, "utf8");
  await fillAndCreate(page);
  const [response] = await Promise.all([
    page.waitForResponse((res) => res.url().endsWith("/unfinished/save")),
    page.getByRole("button", { name: "Create entry" }).click(),
  ]);
  expect(response.status()).toBe(409);
  expect(existsSync(FILE)).toBe(true);
  expect(readFileSync(FILE, "utf8")).toBe(before);
});
