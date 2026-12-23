import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { connect as connectDb } from "@myblog/db/client";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { CONTENT_ROOT, LOCAL_DB_URL } from "../playwright.config.ts";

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

const status = (page: Page) => page.locator(".adm-save-words");
const heard = (page: Page) => page.locator(".adm-save [role=status]");
const SAVED = /^(All edits saved|Everything is live)$/;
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
  await expect(status(page)).toHaveText(SAVED);
  await expect.poll(async () => (await storedValue("site_features"))?.shelf).toBe(false);
  await page.getByRole("switch", { name: "Writing" }).press("Space");
  await expect(page.getByRole("switch", { name: "RSS feed" })).toHaveAccessibleDescription(
    /Needs Writing, which is off/,
  );
  await expect.poll(async () => (await storedValue("site_features"))?.writing).toBe(false);
  await expect(status(page)).toHaveText(SAVED);

  await page.getByRole("navigation", { name: "Settings tabs" }).getByText("Site").click();
  await expect(page).toHaveURL(/\/settings\/site$/);
  await expect(name(page)).toBeEnabled();
  await page.getByLabel("Language").selectOption("other");
  await page.getByLabel("Language tag").fill("nl");
  await expect(status(page)).toHaveText(SAVED);
  await expect.poll(async () => (await storedValue("site_identity"))?.language).toBe("nl");

  await menu.getByRole("link", { name: "Design" }).click();
  await expect(page.getByRole("radio", { name: "Moss" })).toBeEnabled();
  await page.getByRole("radio", { name: "Moss" }).check();
  await page.getByRole("button", { name: "Light" }).click();
  await expect(status(page)).toHaveText(SAVED);
  await expect
    .poll(() => storedValue("site_design"))
    .toEqual({ templateId: "margin-notes", accent: "#a9c181", colorMode: "light" });
});

test("typing is saved after a pause and said in words", async ({ page }) => {
  await openSite(page);
  await expect(status(page)).toHaveText(SAVED);
  await name(page).press("End");
  await name(page).pressSequentially(" of Sample");
  await expect(status(page)).toHaveText("Unsaved changes");
  expect(await storedValue("site_identity")).toBeUndefined();
  await expect(status(page)).toHaveText(SAVED);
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
  await expect(status(page)).toHaveText(SAVED);
  await expect(address).toHaveAttribute("aria-invalid", "false");
});

test("two saves at once are one state, told once, and a failure outlasts a good one", async ({
  page,
}) => {
  await page.goto("/settings");
  const releases: (() => void)[] = [];
  await page.route("**/settings/save/features", async (route) => {
    await new Promise<void>((release) => releases.push(release));
    await route.continue();
  });
  const said: string[] = [];
  await page.exposeFunction("said", (words: string) => said.push(words));
  const rss = page.getByRole("switch", { name: "RSS feed" });
  await expect(rss).toBeEnabled();
  await heard(page).evaluate((region) => {
    const tell = (window as unknown as { said: (words: string) => void }).said;
    new MutationObserver(() => region.textContent && tell(region.textContent)).observe(region, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  await rss.click();
  await rss.click();
  await expect(status(page)).toHaveText("Saving");
  await expect.poll(() => releases.length).toBe(1);
  releases[0]?.();
  await expect.poll(() => releases.length).toBe(2);
  await expect(status(page)).toHaveText("Saving");
  releases[1]?.();
  await expect(status(page)).toHaveText(SAVED);
  await expect(heard(page)).toHaveText("All edits saved");
  expect(said).toEqual(["All edits saved"]);
});

async function twoTabs(context: BrowserContext): Promise<[Page, Page]> {
  const first = await context.newPage();
  const second = await context.newPage();
  await openSite(first);
  await openSite(second);
  await name(first).fill("From the first tab");
  await expect(status(first)).toHaveText(SAVED);
  await name(second).fill("From the second tab");
  await expect(status(second)).toHaveText("Not saved. Changed elsewhere.");
  await expect(second.locator(".adm-notice")).toContainText("changed somewhere else");
  expect((await storedValue("site_identity"))?.name).toBe("From the first tab");
  return [first, second];
}

test("a change from another tab is a conflict that reload settles", async ({ context }) => {
  const [, second] = await twoTabs(context);
  const asked = dialogs(second, () => false);
  await second.getByRole("button", { name: "Reload that version" }).click();
  await expect(name(second)).toHaveValue("From the first tab");
  await expect(status(second)).toHaveText(SAVED);
  expect(asked).toEqual([]);
});

test("a change from another tab is a conflict that overwrite settles", async ({ context }) => {
  const [, second] = await twoTabs(context);
  await second.getByRole("button", { name: "Overwrite with mine" }).click();
  await expect(status(second)).toHaveText(SAVED);
  expect((await storedValue("site_identity"))?.name).toBe("From the second tab");
});

const SAVES = "**/settings/save/identity";

test("going offline and back is said and then saved, with no axe violations", async ({
  page,
  context,
}) => {
  await openSite(page);
  await context.setOffline(true);
  await name(page).fill("While offline");
  await expect(status(page)).toHaveText("Connection lost. Trying again.");
  await expect(heard(page)).toHaveText("Connection lost. Trying again.");
  await expect(page.locator(".adm-actions .adm-uncounted")).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await context.setOffline(false);
  await expect(status(page)).toHaveText(SAVED, { timeout: 25_000 });
  await expect(page.locator(".adm-actions .adm-uncounted")).toBeHidden();
  expect((await storedValue("site_identity"))?.name).toBe("While offline");
});

test("a narrow screen hides the calm words and shows a failure", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openSite(page);
  await expect(status(page)).toHaveText(SAVED);
  await expect(status(page)).toBeHidden();
  const title = await page.getByRole("heading", { level: 1, name: "Settings" }).boundingBox();
  expect((await page.locator(".adm-actions .adm-btn").first().boundingBox())?.x).toBe(title?.x);
  await page.getByLabel("Site address").fill("https://example.com/");
  await expect(status(page)).toHaveText("Not saved. Fix the marked fields.");
  await expect(status(page)).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("a server that goes away and comes back gets the change", async ({ page }) => {
  await openSite(page);
  await page.route(SAVES, (route) => route.abort("connectionrefused"));
  await name(page).fill("While away");
  await expect(status(page)).toHaveText("Connection lost. Trying again.");
  await page.unroute(SAVES);
  await expect(status(page)).toHaveText(SAVED, { timeout: 20_000 });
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
  await expect(status(page)).toHaveText(SAVED, { timeout: 15_000 });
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
  await expect(status(page)).toHaveText("Not saved. Connection lost.");
  await expect(page.locator(".adm-notice")).toContainText("Could not reach the dashboard");
  await page.unroute(SAVES);
  await failed.click();
  await page.clock.runFor(1_000);
  await expect(status(page)).toHaveText(SAVED);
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

test.describe("connections", () => {
  const folder = join(CONTENT_ROOT, "secrets");
  const file = join(folder, "connections.json");
  const KEY = "made-up-SECRET-0123456789abcdefgh";
  let outcome = "works";
  let sent: { route: string; value: unknown }[] = [];

  async function plant(services: object, mode = 0o600): Promise<void> {
    await mkdir(folder, { recursive: true });
    await writeFile(file, JSON.stringify({ version: 1, services }));
    await chmod(file, mode);
  }

  const kept = (result: string | null) => ({
    id: "planted",
    key: KEY,
    test: result && { result, at: new Date().toISOString() },
  });

  const card = (page: Page, name: string) =>
    page.locator(".adm-conn > section").filter({ has: page.getByRole("heading", { name }) });

  async function open(page: Page): Promise<void> {
    await page.goto("/settings/connections");
    await expect(page.getByRole("button", { name: "key for Vercel" })).toBeEnabled();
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

  test.beforeEach(async ({ page }) => {
    await rm(folder, { recursive: true, force: true });
    outcome = "works";
    sent = [];
    await page.route(/\/settings\/save\/key-(save|test)$/, async (route) => {
      const { value } = route.request().postDataJSON();
      if (typeof value.key === "string" && value.key.length < 16) return route.continue();
      sent.push({ route: route.request().url().split("/").at(-1) ?? "", value });
      return route.fulfill({
        json: {
          status: "saved",
          version: "kept",
          value: { saved: true, test: { result: outcome, ago: "just now" } },
        },
      });
    });
  });

  test.afterAll(() => rm(folder, { recursive: true, force: true }));

  test("is a settings tab where a key is added with the keyboard", async ({ page }) => {
    await page.goto("/settings");
    await page.getByRole("link", { name: "Connections" }).click();
    const add = page.getByRole("button", { name: "Add key for Vercel" });
    await expect(add).toBeEnabled();
    expect(await violations(page)).toEqual([]);
    await add.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Vercel key" });
    const field = dialog.getByLabel("Key", { exact: true });
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute("type", "password");
    await expect(field).toHaveAttribute("autocomplete", "off");
    expect(await violations(page)).toEqual([]);

    await field.fill("half typed");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(add).toBeFocused();
    await add.press("Enter");
    await expect(field).toHaveValue("");

    await field.fill(KEY);
    await field.press("Enter");
    await expect(dialog).toBeHidden();
    expect(sent).toEqual([{ route: "key-save", value: { service: "vercel", key: KEY } }]);
    await expect(card(page, "Vercel").getByRole("status")).toHaveText(
      "Saved. Vercel works: the key was accepted.",
    );
    await expect(card(page, "Vercel").getByText("Connected", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Replace key for Vercel" })).toBeFocused();
    expect(page.url()).not.toContain("SECRET");
    expect(await page.content()).not.toContain("SECRET");
  });

  test("stays open when reopened before the last close has been reported", async ({ page }) => {
    await open(page);
    const add = page.getByRole("button", { name: "Add key for Vercel" });
    await add.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.evaluate(async () => {
      document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true }));
      await Promise.resolve();
      document.querySelector<HTMLButtonElement>('[aria-label="Add key for Vercel"]')?.click();
      await new Promise((done) => setTimeout(done, 300));
    });
    await expect(page.getByRole("dialog", { name: "Vercel key" })).toBeVisible();
  });

  test("shows when GitHub was last synced", async ({ page }) => {
    const connection = owner();
    const [batch] = await connection.sql<{ id: string }[]>`
      insert into sync_batches (status, finished_at)
      values ('complete', now() - interval '1 hour') returning id`;
    try {
      await open(page);
      await expect(card(page, "GitHub").getByText("1 hour ago")).toBeVisible();
    } finally {
      await connection.sql`delete from sync_batches where id = ${batch?.id ?? null}`;
      await connection.close();
    }
  });

  test("says each result of a test on its card", async ({ page }) => {
    await plant({ github: kept(null) });
    await open(page);
    const github = card(page, "GitHub");
    await expect(github.getByText("Saved, not tested")).toBeVisible();
    for (const [result, words] of [
      ["refused", "The key was refused."],
      ["unreachable", "GitHub could not be reached."],
      ["unexpected", "GitHub gave an unexpected answer."],
      ["works", "GitHub works: the key was accepted."],
    ] as const) {
      outcome = result;
      await page.getByRole("button", { name: "Test GitHub" }).press("Enter");
      await expect(github.getByRole("status")).toHaveText(words);
      await expect(page.getByRole("button", { name: "Test GitHub" })).toBeFocused();
    }
  });

  test("refuses a short key at its field, on the server", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Add key for Anthropic" }).press("Enter");
    const dialog = page.getByRole("dialog", { name: "Anthropic key" });
    const field = dialog.getByLabel("Key", { exact: true });
    await field.fill("abc");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(field).toHaveAccessibleDescription(/Paste the whole key/);
    await expect(field).toHaveAttribute("aria-invalid", "true");
    expect(await violations(page)).toEqual([]);
    await expect(readFile(file)).rejects.toThrow();
  });

  test("shows a key being saved in the top bar and leaves the telling to the card", async ({
    page,
  }) => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route(/\/settings\/save\/key-save$/, async (route) => {
      await held;
      await route.fallback();
    });
    await open(page);
    await expect(status(page)).toHaveText(SAVED);
    await page.getByRole("button", { name: "Add key for Vercel" }).press("Enter");
    const field = page.getByRole("dialog").getByLabel("Key", { exact: true });
    await field.fill(KEY);
    await field.press("Enter");
    await expect(status(page)).toHaveText("Saving");
    answer();
    await expect(card(page, "Vercel").getByRole("status")).toContainText("Saved.");
    await expect(status(page)).toHaveText(SAVED);
    await expect(heard(page)).toHaveText("");
  });

  test("says on the card why a save failed after its dialog was closed", async ({ page }) => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route(/\/settings\/save\/key-save$/, async (route) => {
      await held;
      await route.fulfill({
        status: 422,
        json: { status: "invalid", problems: [{ path: "", reason: "The file is damaged." }] },
      });
    });
    await open(page);
    await page.getByRole("button", { name: "Add key for Vercel" }).press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Key", { exact: true }).fill(KEY);
    await dialog.getByRole("button", { name: "Save" }).press("Enter");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    answer();
    await expect(card(page, "Vercel").getByRole("status")).toHaveText("The file is damaged.");
    await expect(status(page)).toHaveText("Not saved. The dashboard refused it.");
    await expect(heard(page)).toHaveText("");
  });

  test("never sends a saved key to the browser", async ({ page }) => {
    await plant({ vercel: kept("works"), github: kept("refused"), anthropic: kept(null) });
    const bodies: string[] = [];
    page.on("response", async (response) => {
      bodies.push(await response.text().catch(() => ""));
    });
    await open(page);
    await expect(card(page, "Vercel").getByText("Connected", { exact: true })).toBeVisible();
    await expect(card(page, "GitHub").getByText("Key refused")).toBeVisible();
    await expect(card(page, "Anthropic").getByText("Saved, not tested")).toBeVisible();
    await page.waitForLoadState("networkidle");
    const html = await (await page.request.get("/settings/connections")).text();
    const flight = await (
      await page.request.get("/settings/connections", { headers: { RSC: "1" } })
    ).text();
    expect(flight).toContain('"database":"up"');
    expect(bodies.length).toBeGreaterThan(0);
    for (const text of [html, flight, await page.content(), ...bodies]) {
      expect(text).not.toContain("made-up-SECRET");
    }
    expect(await violations(page)).toEqual([]);
  });

  test("asks before it removes a key, and then removes it", async ({ page }) => {
    await plant({ vercel: kept("works"), github: kept("works") });
    await open(page);
    const replace = page.getByRole("button", { name: "Replace key for Vercel" });
    await replace.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Vercel key" });
    await dialog.getByRole("button", { name: "Remove key" }).press("Enter");
    await expect(dialog.getByRole("button", { name: "Keep it" })).toBeFocused();
    expect(await violations(page)).toEqual([]);
    expect(await readFile(file, "utf8")).toContain('"vercel"');
    await dialog.getByRole("button", { name: "Keep it" }).press("Enter");
    await expect(dialog.getByLabel("Key", { exact: true })).toBeFocused();
    await dialog.getByRole("button", { name: "Remove key" }).press("Enter");
    await dialog.getByRole("button", { name: "Remove key" }).press("Enter");
    await expect(dialog).toBeHidden();
    await expect(card(page, "Vercel").getByRole("status")).toHaveText("Removed.");
    await expect(page.getByRole("button", { name: "Add key for Vercel" })).toBeFocused();
    const left = JSON.parse(await readFile(file, "utf8"));
    expect(Object.keys(left.services)).toEqual(["github"]);
  });

  test("takes no change from another origin", async ({ page }) => {
    await plant({ vercel: kept("works") });
    const before = await readFile(file, "utf8");
    for (const [route, value] of [
      ["key-save", { service: "vercel", key: `${KEY}2` }],
      ["key-test", { service: "vercel" }],
      ["key-remove", { service: "vercel" }],
    ] as const) {
      const response = await page.request.post(`/settings/save/${route}`, {
        headers: { origin: "http://evil.localhost:4100" },
        data: { save: "another-origin-save", version: null, value },
      });
      expect(response.status()).toBe(403);
    }
    expect(await readFile(file, "utf8")).toBe(before);
  });

  for (const colorScheme of ["dark", "light"] as const) {
    test(`says what to do about a file it cannot use, in ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      for (const [mode, words] of [
        [0o644, "Run: chmod 600 secrets/connections.json"],
        [0o600, "is damaged"],
      ] as const) {
        await plant({ vercel: mode === 0o600 ? { key: KEY } : kept(null) }, mode);
        const before = await readFile(file, "utf8");
        await page.goto("/settings/connections");
        await expect(page.getByText(words)).toBeVisible();
        await expect(page.locator(".adm-conn button")).toHaveCount(0);
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        expect(await readFile(file, "utf8")).toBe(before);
      }
    });
  }
});
