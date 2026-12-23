import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { CONTENT_ROOT, VERCEL_PORT } from "../playwright.config.ts";
import { expect, test } from "./csp-watch.ts";
import { FAKE_TOKEN, fakeVercel } from "./fake-vercel.ts";

const PASSWORD = "reader-password-1";
const SECRETS = [PASSWORD, "embed-secret-0123456789", "anthropic-key-0123456789", FAKE_TOKEN];
const DOTENV = [
  `PROD_WEB_READER_URL=postgres://web_reader.ref:${PASSWORD}@pooler.example.com:6543/postgres`,
  "PROD_EMBED_URL=https://ref.example.com/functions/v1/embed",
  "PROD_EMBED_SECRET=embed-secret-0123456789",
].join("\n");
const folder = join(CONTENT_ROOT, "secrets");
const dotenv = join(CONTENT_ROOT, ".env");

const fake = fakeVercel();

test.beforeAll(async () => {
  await fake.start(VERCEL_PORT);
});

test.afterAll(async () => {
  await fake.stop();
  await rm(folder, { recursive: true, force: true });
  await rm(dotenv, { force: true });
});

test.beforeEach(async () => {
  fake.state.variables.clear();
  fake.state.requests.length = 0;
  fake.state.refuse.clear();
  fake.state.deployStatus = 200;
  const at = Date.now() - 3 * 3_600_000;
  fake.state.deployments = [{ state: "READY", created: at, buildingAt: at, ready: at + 134_000 }];
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  await writeFile(dotenv, DOTENV);
  const kept = (key: string) => ({
    id: "planted",
    key,
    test: { result: "works", at: new Date().toISOString() },
  });
  const services = { vercel: kept(FAKE_TOKEN), anthropic: kept("anthropic-key-0123456789") };
  await writeFile(join(folder, "connections.json"), JSON.stringify({ version: 1, services }), {
    mode: 0o600,
  });
});

const card = (page: Page) =>
  page
    .locator(".adm-conn > section")
    .filter({ has: page.getByRole("heading", { name: "Vercel" }) });

async function accessible(page: Page): Promise<void> {
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map((each) => `${colorScheme} ${each.id}`)).toEqual([]);
  }
}

async function openDrawer(page: Page): Promise<Locator> {
  await page.goto("/settings/connections");
  const button = page.getByRole("button", { name: "Project and keys for Vercel" });
  await expect(button).toBeEnabled();
  await button.press("Enter");
  const drawer = page.getByRole("dialog", { name: "Vercel project and keys" });
  await expect(drawer.getByLabel("Project")).toBeVisible();
  return drawer;
}

async function choose(drawer: Locator, name: string): Promise<void> {
  await drawer.getByLabel("Project").selectOption({ label: name });
  await drawer.getByRole("button", { name: "Use this project" }).press("Enter");
  await expect(drawer.getByRole("list", { name: "What will be sent" })).toBeVisible();
}

const row = (drawer: Locator, name: string) =>
  drawer.locator(".adm-keys li").filter({ has: drawer.page().getByText(name, { exact: true }) });

test("picks a project, shows the names, sends them once and rebuilds", async ({ page }) => {
  const answers: string[] = [];
  page.on("response", async (response) => {
    if (response.url().includes("/settings")) answers.push(await response.text().catch(() => ""));
  });
  const drawer = await openDrawer(page);
  await choose(drawer, "sample-site");
  await expect(row(drawer, "DATABASE_URL_WEB_READER")).toContainText("Will be sent, secret");
  await expect(row(drawer, "PERSONA_MODEL")).toContainText("Add PERSONA_MODEL to the .env file.");
  expect(fake.writes()).toEqual([]);

  await drawer.getByRole("button", { name: "Send keys to Vercel" }).press("Enter");
  await expect(drawer.getByRole("status")).toHaveText("Sent 5. Rebuild so your site uses them.");
  await expect(row(drawer, "EMBED_SECRET")).toContainText("Sent, secret");
  expect(fake.writes()).toHaveLength(5);
  const send = drawer.getByRole("button", { name: "Send keys to Vercel" });
  await expect(send).toHaveAttribute("aria-disabled", "true");

  await drawer.getByRole("button", { name: "Rebuild now" }).press("Enter");
  await expect(drawer.getByRole("status")).toHaveText("Your site is being rebuilt.");
  expect(fake.writes().at(-1)?.path).toBe("/v13/deployments?forceNew=1");
  await accessible(page);

  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  const opener = page.getByRole("button", { name: "Project and keys for Vercel" });
  await expect(opener).toBeFocused();
  await expect(card(page).getByRole("status")).toHaveText("Project: sample-site.");

  await page.reload();
  await expect(card(page)).toContainText("Last buildBuilding, just now");
  answers.push(await page.content());
  for (const secret of SECRETS) expect(answers.join("")).not.toContain(secret);
});

test("says which names did not go and sends only those again", async ({ page }) => {
  fake.state.refuse.add("EMBED_SECRET");
  const drawer = await openDrawer(page);
  await choose(drawer, "team-site (Sample team)");
  await drawer.getByRole("button", { name: "Send keys to Vercel" }).click();
  await expect(drawer.getByRole("status")).toHaveText("Sent 4. 1 did not go: send again.");
  await expect(row(drawer, "EMBED_SECRET")).toContainText("Vercel refused it (ENV_CONFLICT).");
  await accessible(page);

  fake.state.refuse.clear();
  await drawer.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Project and keys for Vercel" }).click();
  await expect(row(drawer, "EMBED_SECRET")).toContainText("Will be sent");
  await expect(row(drawer, "MYBLOG_SITE")).toContainText("Already in Vercel");
  await drawer.getByRole("button", { name: "Send keys to Vercel" }).click();
  await expect(drawer.getByRole("status")).toHaveText("Sent 1. Rebuild so your site uses them.");
});

test("shows the last build's state and time on the card", async ({ page }) => {
  await openDrawer(page).then((drawer) => choose(drawer, "sample-site"));
  await page.reload();
  await expect(card(page)).toContainText("Last buildReady in 2 min 14 s, 3 hours ago");
  await accessible(page);
});

test("a release whose rebuild failed says so and tries again", async ({ page }) => {
  await openDrawer(page).then((drawer) => choose(drawer, "sample-site"));
  const change = { key: "sample", title: "Sample change", area: "Shelf", happened: "new" };
  const review = {
    token: "a".repeat(64),
    everReleased: true,
    searchBehind: false,
    changes: [{ ...change, urgent: false }],
    unreadable: [],
    blockers: [],
  };
  await page.route("**/live/review", (route) => route.fulfill({ json: { status: "ok", review } }));
  const value = { count: 1, rebuild: "failed", search: "done", previous: null };
  await page.route("**/live/release", (route) =>
    route.fulfill({ json: { status: "saved", version: "release", value } }),
  );
  await page.goto("/settings/connections");
  await page.locator('.adm-actions a[href="/live"]').click();
  const drawer = page.locator("dialog.adm-drawer[open]");
  await drawer.getByRole("button", { name: "Make it live" }).click();
  await expect(drawer.getByText("1 change is live now.")).toBeVisible();
  await expect(drawer.getByText("The rebuild did not start")).toBeVisible();
  await accessible(page);

  await drawer.getByRole("button", { name: "Try the rebuild again" }).press("Enter");
  await expect(drawer.getByText("Your public site is being rebuilt.")).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Try the rebuild again" })).toHaveCount(0);
  expect(fake.writes().map((request) => request.path)).toEqual(["/v13/deployments?forceNew=1"]);
});
