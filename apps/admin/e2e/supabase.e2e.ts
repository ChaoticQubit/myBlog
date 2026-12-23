import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { freshState, type HostedState, takeJob, writeState } from "@myblog/db/hosted-state";
import { expect, type Page, test } from "@playwright/test";
import { CONTENT_ROOT } from "../playwright.config.ts";

const REF = "abcdefghijklmnopqrst";
const PASSWORD = "made-up-database-password";
const ADDRESS = `postgresql://postgres.${REF}:${PASSWORD}@aws-0-eu-west-1.pooler.supabase.com:5432/postgres`;
const folder = join(CONTENT_ROOT, "secrets");
const file = join(folder, "connections.json");
const dir = join(folder, "supabase");

const state = (over: Partial<HostedState>) => writeState(dir, { ...freshState(REF), ...over });

async function plant(): Promise<void> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const made = "made-password-0123456789";
  const hosted = { address: ADDRESS, webReader: made, indexer: made, ownerAdmin: made, salt: made };
  await writeFile(file, JSON.stringify({ version: 1, services: {}, hosted }), { mode: 0o600 });
}

const card = (page: Page) =>
  page
    .locator(".adm-conn > section")
    .filter({ has: page.getByRole("heading", { name: "Supabase" }) });

async function open(page: Page): Promise<void> {
  await page.goto("/settings/connections");
  await expect(page.getByRole("button", { name: "key for Supabase" })).toBeEnabled();
}

async function violations(page: Page): Promise<string[]> {
  const found: string[] = [];
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const { violations } = await new AxeBuilder({ page }).analyze();
    found.push(...violations.map((each) => `${colorScheme} ${each.id}`));
  }
  return found;
}

test.beforeEach(() => rm(folder, { recursive: true, force: true }));
test.afterAll(() => rm(folder, { recursive: true, force: true }));

test("an address is refused in plain words, then saved and never shown", async ({ page }) => {
  await open(page);
  await expect(card(page)).toContainText("Not connected");
  expect(await violations(page)).toEqual([]);
  await page.getByRole("button", { name: "Add key for Supabase" }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Supabase address" });
  const field = dialog.getByLabel("Database address");
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute("type", "password");
  await field.fill(ADDRESS.replace(":5432", ":6543"));
  await field.press("Enter");
  await expect(dialog).toContainText("Port 6543 is the transaction pooler");
  expect(await violations(page)).toEqual([]);
  await field.fill(ADDRESS);
  await field.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(card(page)).toContainText("Saved.");
  await expect(card(page)).toContainText("Not in use");
  expect(JSON.parse(await readFile(file, "utf8")).hosted.address).toBe(ADDRESS);
  expect(await (await page.request.get("/settings/connections")).text()).not.toContain(PASSWORD);
});

test("set up is asked of the helper and its steps are followed", async ({ page }) => {
  await plant();
  await open(page);
  await page.getByRole("button", { name: "Set up Supabase" }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Set up Supabase" });
  expect(await violations(page)).toEqual([]);
  await dialog.getByRole("button", { name: "Set up", exact: true }).press("Enter");
  await expect.poll(() => takeJob(dir), { intervals: [50] }).toBe("setup");
  const title = "Create the tables and roles";
  const job = { verb: "setup" as const, words: "" };
  state({ job: { ...job, state: "running", steps: [{ title, state: "running" }] } });
  await expect(dialog.getByRole("listitem")).toContainText(`${title}Working`);
  const words = "The database password was refused.";
  state({ job: { ...job, words, state: "failed", steps: [{ title, state: "failed" }] } });
  await expect(dialog.getByRole("listitem")).toContainText(`${title}Failed`);
  await expect(dialog.getByRole("status")).toHaveText(words);
  expect(await violations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(card(page)).toContainText(words);
});

test("says so when no helper is running", async ({ page }) => {
  await plant();
  await open(page);
  await page.getByRole("button", { name: "Test Supabase" }).press("Enter");
  await expect(card(page).getByRole("alert")).toContainText("helper is not running", {
    timeout: 10_000,
  });
});

test("offers the switch only after an equal copy, and a way back with its cost", async ({
  page,
}) => {
  await plant();
  const copy = { at: new Date().toISOString(), equal: false, tables: 24, rows: 130 };
  state({ setUp: true, copy });
  await open(page);
  await page.getByRole("button", { name: "Set up Supabase" }).click();
  const dialog = page.getByRole("dialog", { name: "Set up Supabase" });
  await expect(dialog).toContainText("24 tables, 130 rows, not equal.");
  await expect(dialog.getByRole("button", { name: "Switch to online" })).toHaveCount(0);
  state({ setUp: true, copy: { ...copy, equal: true } });
  await open(page);
  await page.getByRole("button", { name: "Set up Supabase" }).click();
  await expect(dialog.getByRole("button", { name: "Switch to online" })).toBeVisible();
  expect(await violations(page)).toEqual([]);
  state({ setUp: true, copy: { ...copy, equal: true }, use: "hosted" });
  await open(page);
  await expect(card(page)).toContainText("Your content is online.");
  await page.getByRole("button", { name: "Set up Supabase" }).click();
  await dialog.getByRole("button", { name: "Go back to this computer" }).press("Enter");
  await expect(dialog).toContainText("Changes made online stay online.");
  expect(await violations(page)).toEqual([]);
  await dialog.getByRole("button", { name: "Stay online" }).press("Enter");
  await expect(dialog.getByRole("button", { name: "Go back to this computer" })).toBeVisible();
});
