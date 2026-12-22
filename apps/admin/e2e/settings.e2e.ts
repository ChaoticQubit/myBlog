import { connect as connectDb } from "@myblog/db/client";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { LOCAL_DB_URL } from "../playwright.config.ts";

const KEYS = ["site_features", "site_identity", "site_design"];
const owner = () => connectDb("owner_admin", { DATABASE_URL_OWNER_ADMIN: LOCAL_DB_URL });

type Row = { key: string; value: string; public: boolean };
let kept: Row[] = [];

async function clearRows(): Promise<void> {
  const connection = owner();
  await connection.sql`delete from settings where key in ${connection.sql(KEYS)}`;
  await connection.close();
}

async function storedValue(key: string): Promise<Record<string, unknown> | undefined> {
  const connection = owner();
  const [row] = await connection.sql<{ value: Record<string, unknown> }[]>`
    select value from settings where key = ${key}`;
  await connection.close();
  return row?.value;
}

test.beforeAll(async () => {
  const connection = owner();
  kept = await connection.sql<Row[]>`
    select key, value::text as value, public from settings
    where key in ${connection.sql(KEYS)}`;
  await connection.close();
});

test.beforeEach(clearRows);

test.afterAll(async () => {
  await clearRows();
  const connection = owner();
  for (const row of kept) {
    await connection.sql`insert into settings (key, value, public)
      values (${row.key}, ${row.value}::text::jsonb, ${row.public})`;
  }
  await connection.close();
});

const status = (page: Page) => page.locator(".adm-save [role=status]");
const name = (page: Page) => page.getByLabel("Site name");

async function openSite(page: Page): Promise<void> {
  await page.goto("/settings/site");
  await expect(name(page)).toBeEnabled();
}

function dialogs(page: Page, answer: () => boolean): string[] {
  const seen: string[] = [];
  page.on("dialog", async (dialog) => {
    seen.push(dialog.type());
    await (answer() ? dialog.accept() : dialog.dismiss());
  });
  return seen;
}

test("features, site and design are saved from the menu", async ({ page }) => {
  await page.goto("/");
  const menu = page.getByRole("navigation", { name: "Admin sections" });
  await menu.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();

  const shelf = page.getByRole("switch", { name: "Shelf" });
  await expect(shelf).toHaveAttribute("aria-checked", "true");
  await shelf.click();
  await expect(shelf).toHaveAttribute("aria-checked", "false");
  await expect(status(page)).toHaveText("Saved");
  await expect.poll(async () => (await storedValue("site_features"))?.shelf).toBe(false);
  await page.getByRole("switch", { name: "Writing" }).press("Space");
  await expect(page.getByRole("switch", { name: "RSS feed" })).toHaveAccessibleDescription(
    /Needs Writing, which is off/,
  );
  await expect.poll(async () => (await storedValue("site_features"))?.writing).toBe(false);
  await expect(status(page)).toHaveText("Saved");

  await page.getByRole("navigation", { name: "Settings tabs" }).getByText("Site").click();
  await expect(page).toHaveURL(/\/settings\/site$/);
  await expect(name(page)).toBeEnabled();
  await page.getByLabel("Language").selectOption("other");
  await page.getByLabel("Language tag").fill("nl");
  await expect(status(page)).toHaveText("Saved");
  await expect.poll(async () => (await storedValue("site_identity"))?.language).toBe("nl");

  await menu.getByRole("link", { name: "Design" }).click();
  await expect(page.getByRole("radio", { name: "Moss" })).toBeEnabled();
  await page.getByRole("radio", { name: "Moss" }).check();
  await page.getByRole("button", { name: "Light" }).click();
  await expect(status(page)).toHaveText("Saved");
  await expect
    .poll(() => storedValue("site_design"))
    .toEqual({ templateId: "margin-notes", accent: "#a9c181", colorMode: "light" });
});

test("typing is saved after a pause and said in words", async ({ page }) => {
  await openSite(page);
  await expect(status(page)).toHaveText("Saved");
  await name(page).press("End");
  await name(page).pressSequentially(" of Sample");
  await expect(status(page)).toHaveText("Unsaved changes");
  expect(await storedValue("site_identity")).toBeUndefined();
  await expect(status(page)).toHaveText("Saved");
  expect((await storedValue("site_identity"))?.name).toBe("My site of Sample");
});

test("a field problem is shown at its field", async ({ page }) => {
  await openSite(page);
  const address = page.getByLabel("Site address");
  await address.fill("https://example.com/");
  await expect(status(page)).toHaveText("Not saved. Fix the marked fields.");
  await expect(address).toHaveAttribute("aria-invalid", "true");
  await expect(address).toHaveAccessibleDescription(/nothing after the name/);
  await expect(page.getByRole("button", { name: "Try again" })).toBeHidden();
  expect(await storedValue("site_identity")).toBeUndefined();
  await address.fill("https://example.com");
  await expect(status(page)).toHaveText("Saved");
  await expect(address).toHaveAttribute("aria-invalid", "false");
});

async function twoTabs(context: BrowserContext): Promise<[Page, Page]> {
  const first = await context.newPage();
  const second = await context.newPage();
  await openSite(first);
  await openSite(second);
  await name(first).fill("From the first tab");
  await expect(status(first)).toHaveText("Saved");
  await name(second).fill("From the second tab");
  await expect(status(second)).toContainText("changed somewhere else");
  expect((await storedValue("site_identity"))?.name).toBe("From the first tab");
  return [first, second];
}

test("a change from another tab is a conflict that reload settles", async ({ context }) => {
  const [, second] = await twoTabs(context);
  const asked = dialogs(second, () => false);
  await second.getByRole("button", { name: "Reload that version" }).click();
  await expect(name(second)).toHaveValue("From the first tab");
  await expect(status(second)).toHaveText("Saved");
  expect(asked).toEqual([]);
});

test("a change from another tab is a conflict that overwrite settles", async ({ context }) => {
  const [, second] = await twoTabs(context);
  await second.getByRole("button", { name: "Overwrite with mine" }).click();
  await expect(status(second)).toHaveText("Saved");
  expect((await storedValue("site_identity"))?.name).toBe("From the second tab");
});

const SAVES = "**/settings/save/identity";

test("a server that goes away and comes back gets the change", async ({ page }) => {
  await openSite(page);
  await page.route(SAVES, (route) => route.abort("connectionrefused"));
  await name(page).fill("While away");
  await expect(status(page)).toHaveText("Connection lost. Trying again.");
  await page.unroute(SAVES);
  await expect(status(page)).toHaveText("Saved", { timeout: 20_000 });
  expect((await storedValue("site_identity"))?.name).toBe("While away");
});

test("an answer that is lost after the save is not reported as a conflict", async ({ page }) => {
  await openSite(page);
  let lose = true;
  await page.route(SAVES, async (route) => {
    if (!lose) return route.continue();
    lose = false;
    await route.fetch();
    await route.abort("connectionreset");
  });
  await name(page).fill("Answer lost");
  await expect(status(page)).toHaveText("Saved", { timeout: 15_000 });
  expect((await storedValue("site_identity"))?.name).toBe("Answer lost");
});

test("after the last retry the owner can try again", async ({ page }) => {
  await page.clock.install();
  await openSite(page);
  await page.route(SAVES, (route) => route.abort("connectionrefused"));
  await name(page).fill("Given up");
  const failed = page.getByRole("button", { name: "Try again" });
  await expect
    .poll(
      async () => {
        await page.clock.runFor(5_000);
        return failed.isVisible();
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  await expect(status(page)).toContainText("Could not reach the dashboard");
  await page.unroute(SAVES);
  await failed.click();
  await page.clock.runFor(1_000);
  await expect(status(page)).toHaveText("Saved");
});

const overview = (page: Page) =>
  page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Overview" });

test("a link asks once, and staying keeps the text", async ({ page }) => {
  await openSite(page);
  let leave = false;
  const asked = dialogs(page, () => leave);
  await name(page).fill("Not yet saved");
  await overview(page).click();
  expect(asked).toEqual(["confirm"]);
  await expect(name(page)).toHaveValue("Not yet saved");
  leave = true;
  await name(page).fill("Still not saved");
  await overview(page).click();
  await expect(page).toHaveURL(/\/$/);
  expect(asked).toEqual(["confirm", "confirm"]);
});

test("closing the tab with unsaved text asks", async ({ page }) => {
  await openSite(page);
  const asked = dialogs(page, () => false);
  await name(page).click();
  await page.keyboard.type("x");
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => asked).toEqual(["beforeunload"]);
  expect(page.isClosed()).toBe(false);
});

test("the back button with unsaved text asks", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("navigation", { name: "Settings tabs" }).getByText("Site").click();
  await expect(name(page)).toBeEnabled();
  let leave = false;
  const asked = dialogs(page, () => leave);
  await name(page).click();
  await page.keyboard.type("x");
  await page.evaluate(() => history.back());
  await expect.poll(() => asked).toEqual(["beforeunload"]);
  await expect(page).toHaveURL(/\/settings\/site$/);
  leave = true;
  await page.keyboard.type("y");
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/settings$/);
  expect(asked).toEqual(["beforeunload", "beforeunload"]);
});

test("a broken row says which part and waits for the owner", async ({ page }) => {
  const connection = owner();
  await connection.sql`insert into settings (key, value, public)
    values ('site_design', '{"colorMode": "sepia"}'::text::jsonb, true)`;
  await connection.close();
  await page.goto("/design");
  await expect(page.getByText("The design cannot be read.")).toBeVisible();
  await expect(page.getByText("Opening look: Choose dark or light.")).toBeVisible();
  expect(await storedValue("site_design")).toEqual({ colorMode: "sepia" });
  await page.getByRole("button", { name: "Put back the defaults" }).click();
  await expect(page.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
  expect((await storedValue("site_design"))?.colorMode).toBe("dark");
});
