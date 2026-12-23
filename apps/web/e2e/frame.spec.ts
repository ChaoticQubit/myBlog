import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const ESSAY = "/writing/where-does-an-agent-wake-up";
const ESSAY_TITLE = "Where does an agent wake up?";
const MARKED = [
  ["/", "Home"],
  ["/writing", "Writing"],
  [ESSAY, "Writing"],
  ["/writing/by/year/2026", "Writing"],
  ["/projects/troupekit", "Projects"],
  ["/shelf", "Shelf"],
] as const;
const UNMARKED = ["/contact", "/search", "/no-such-page", "/writing/no-such-essay"];

const menu = (page: Page) => page.getByRole("navigation", { name: "Primary" });
const item = (page: Page, name: string) => menu(page).getByRole("link", { name });
const marked = (page: Page) => menu(page).locator("[aria-current]");

async function follow(page: Page, name: string, url: RegExp) {
  await item(page, name).click();
  await expect(page).toHaveURL(url);
}

async function expectMark(page: Page, name: string | null) {
  if (name === null) {
    await expect(marked(page)).toHaveCount(0);
    return;
  }
  await expect(marked(page)).toHaveText([name]);
  await expect(marked(page)).toHaveAttribute("aria-current", "page");
}

/** Everything a screen reader is told about a page change, by the framework and by the site. */
const announced = (page: Page) =>
  page.evaluate(() => {
    const framework = document.querySelector("next-route-announcer")?.shadowRoot;
    const site = document.querySelector("[data-late-title]");
    return `${framework?.textContent ?? ""}${site?.textContent ?? ""}`;
  });

test.describe("the frame stays across pages", () => {
  test("the header is the same node after a link is followed", async ({ page }) => {
    await page.goto("/");
    const header = await page.locator("header.site-header").elementHandle();
    await follow(page, "Writing", /\/writing$/);
    await expect(page.locator("h1")).toHaveText("Writing");
    expect(await header?.evaluate((node) => node.isConnected)).toBe(true);
    await expect(page.locator("header.site-header")).toHaveCount(1);
    await expect(page.locator("main")).toHaveCount(1);
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await page.goForward();
    await expect(page).toHaveURL(/\/writing$/);
    await expect(page.locator("h1")).toHaveText("Writing");
    expect(await header?.evaluate((node) => node.isConnected)).toBe(true);
  });

  test("moving between pages shifts nothing that stays", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "only Chromium reports layout shifts");
    await page.addInitScript(() => {
      const shifts: number[] = [];
      Object.assign(window, { shifts });
      new PerformanceObserver((list) => {
        shifts.push(...list.getEntries().map((entry) => entry.startTime));
      }).observe({ type: "layout-shift", buffered: true });
    });
    await page.goto("/", { waitUntil: "networkidle" });
    for (const [name, url] of [
      ["Writing", /\/writing$/],
      ["Projects", /\/projects$/],
      ["Home", /\/$/],
    ] as const) {
      await follow(page, name, url);
      await page.evaluate(() => new Promise((done) => setTimeout(done, 500)));
    }
    expect(await page.evaluate(() => (window as unknown as { shifts: number[] }).shifts)).toEqual(
      [],
    );
  });

  test("Tab goes on to the next menu link after one is followed", async ({ page }) => {
    await page.goto("/");
    await item(page, "Writing").focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/writing$/);
    await expect(page.locator("h1")).toHaveText("Writing");
    await expect(item(page, "Writing")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(item(page, "Projects")).toBeFocused();
  });

  test("a link in the page starts the next page at the top and announces its title", async ({
    page,
  }) => {
    await page.goto("/writing");
    const link = page.getByRole("main").getByRole("link", { name: ESSAY_TITLE });
    await link.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${ESSAY}$`));
    await expect(page.locator("h1")).toHaveText(ESSAY_TITLE);
    await expect.poll(() => announced(page)).toContain(ESSAY_TITLE);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    const hidden = await page.evaluate(() => {
      const held = document.activeElement;
      return held !== null && held !== document.body && !held.checkVisibility();
    });
    expect(hidden).toBe(false);
  });

  test("a title that arrives after its page is announced once", async ({ page }) => {
    await page.goto("/writing", { waitUntil: "networkidle" });
    expect(await announced(page)).toBe("");
    await page.evaluate(() => window.history.pushState(null, "", "/writing?late"));
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      document.title = "A late title";
    });
    await expect.poll(() => announced(page)).toBe("A late title");
    await follow(page, "Projects", /\/projects$/);
    const title = await page.title();
    expect(title).not.toBe("A late title");
    await expect.poll(() => announced(page)).toBe(title);
  });

  test("the menu marks the page a visitor is on, also below a section", async ({ page }) => {
    await page.goto("/");
    await expectMark(page, "Home");
    await follow(page, "Writing", /\/writing$/);
    await expectMark(page, "Writing");
    await page.getByRole("main").getByRole("link", { name: ESSAY_TITLE }).click();
    await expect(page).toHaveURL(new RegExp(`${ESSAY}$`));
    await expectMark(page, "Writing");
    await follow(page, "Projects", /\/projects$/);
    await expectMark(page, "Projects");
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${ESSAY}$`));
    await expectMark(page, "Writing");
    await page.goForward();
    await expect(page).toHaveURL(/\/projects$/);
    await expectMark(page, "Projects");
  });

  test("a not-found page marks nothing, before and after a visitor moves", async ({ page }) => {
    await page.goto("/writing/no-such-essay", { waitUntil: "networkidle" });
    await expect(page.locator("h1")).toHaveText("Page not found");
    await expectMark(page, null);
    await follow(page, "Writing", /\/writing$/);
    await expectMark(page, "Writing");
    await page.goBack();
    await expect(page.locator("h1")).toHaveText("Page not found");
    await expectMark(page, null);
    await page.goForward();
    await expect(page.locator("h1")).toHaveText("Writing");
    await expectMark(page, "Writing");
  });

  test("the built pages are marked without JavaScript", async ({ freshContext, baseURL }) => {
    const context = await freshContext({ baseURL, javaScriptEnabled: false });
    const page = await context.newPage();
    for (const [path, name] of MARKED) {
      await page.goto(path);
      await expectMark(page, name);
    }
    for (const path of UNMARKED) {
      await page.goto(path);
      await expect(menu(page)).toBeVisible();
      await expectMark(page, null);
    }
  });

  test("Back closes the search dialog, which keeps what was typed", async ({ page }) => {
    const search = page.getByRole("button", { name: "Search" });
    const dialog = page.getByRole("dialog", { name: "Search" });
    await page.goto("/");
    await follow(page, "Writing", /\/writing$/);
    await search.click();
    await dialog.getByRole("searchbox").fill("troupekit");
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(dialog).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.closest("dialog") ?? null)).toBe(null);
    await search.click();
    await expect(dialog.getByRole("searchbox")).toHaveValue("troupekit");
    await page.goForward();
    await expect(page).toHaveURL(/\/writing$/);
    await expect(dialog).toBeHidden();
  });
});
