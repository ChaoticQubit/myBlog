import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const ESSAY = "/writing/where-does-an-agent-wake-up";
const KEY = "arman.theme";

declare global {
  interface Window {
    __themes?: { dcl: string | undefined; firstFrame: string | undefined; seen: string[] };
  }
}

const RECORD_THEME = `
  (() => {
    const log = { dcl: undefined, firstFrame: undefined, seen: [] };
    window.__themes = log;
    new MutationObserver(() => {
      log.seen.push(document.documentElement.dataset.theme);
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-theme"] });
    document.addEventListener("DOMContentLoaded", () => {
      log.dcl = document.documentElement.dataset.theme;
    });
    requestAnimationFrame(() => {
      log.firstFrame = document.documentElement.dataset.theme;
    });
  })();
`;

const DENY_STORAGE = `
  Object.defineProperty(window, "localStorage", {
    get() {
      throw new DOMException("denied", "SecurityError");
    },
  });
`;

const storeInvalid = `try { localStorage.setItem("${KEY}", "LIGHT"); } catch (e) {}`;

function themeOf(page: Page) {
  return page.evaluate(() => document.documentElement.dataset.theme);
}

async function recorded(page: Page) {
  await page.waitForFunction(() => window.__themes?.firstFrame !== undefined);
  return page.evaluate(() => window.__themes);
}

function switchOf(page: Page) {
  return page.getByRole("button", { name: "Dark mode" });
}

test.describe("A01 theme", () => {
  test("light OS with empty storage paints dark, explicit light persists without a dark frame", async ({
    freshContext,
  }) => {
    const context = await freshContext({ colorScheme: "light" });
    await context.addInitScript(RECORD_THEME);
    const page = await context.newPage();

    await page.goto("/");
    expect(await recorded(page)).toMatchObject({ dcl: "dark", firstFrame: "dark" });
    await expect(switchOf(page)).toHaveAttribute("aria-pressed", "true");

    const home = page.url();
    await switchOf(page).click();
    await expect.poll(() => themeOf(page)).toBe("light");
    await expect(switchOf(page)).toHaveAttribute("aria-pressed", "false");
    expect(page.url()).toBe(home);

    await page.getByRole("link", { name: "Where does an agent wake up?" }).click();
    await expect(page).toHaveURL(new RegExp(`${ESSAY}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Where does an agent wake up?",
    );
    expect(await themeOf(page)).toBe("light");

    await page.reload();
    const afterReload = await recorded(page);
    expect(afterReload).toMatchObject({ dcl: "light", firstFrame: "light" });
    expect(afterReload?.seen.filter((value) => value !== "light")).toEqual([]);
    await expect(switchOf(page)).toHaveAttribute("aria-pressed", "false");
  });

  test("theme persists across a full navigation and toggling keeps the open essay and URL", async ({
    freshContext,
  }) => {
    const context = await freshContext({ colorScheme: "light" });
    await context.addInitScript(RECORD_THEME);
    const page = await context.newPage();

    await page.goto(ESSAY);
    await switchOf(page).click();
    await expect.poll(() => themeOf(page)).toBe("light");
    expect(page.url().endsWith(ESSAY)).toBe(true);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    await page.goto("/");
    expect(await recorded(page)).toMatchObject({ dcl: "light", firstFrame: "light" });

    await switchOf(page).click();
    await expect.poll(() => themeOf(page)).toBe("dark");
    await page.goto(ESSAY);
    expect(await recorded(page)).toMatchObject({ dcl: "dark", firstFrame: "dark" });
  });

  test("storage denied renders dark and the switch still toggles the open page", async ({
    freshContext,
  }) => {
    const context = await freshContext({ colorScheme: "light" });
    await context.addInitScript(DENY_STORAGE);
    await context.addInitScript(RECORD_THEME);
    const page = await context.newPage();

    await page.goto("/");
    expect(await recorded(page)).toMatchObject({ dcl: "dark", firstFrame: "dark" });
    expect(
      await page.evaluate(() => {
        try {
          return typeof window.localStorage;
        } catch {
          return "denied";
        }
      }),
    ).toBe("denied");

    await switchOf(page).click();
    await expect.poll(() => themeOf(page)).toBe("light");
    await switchOf(page).click();
    await expect.poll(() => themeOf(page)).toBe("dark");
  });

  test("an invalid stored value LIGHT gives dark", async ({ freshContext }) => {
    const context = await freshContext({ colorScheme: "light" });
    await context.addInitScript(storeInvalid);
    await context.addInitScript(RECORD_THEME);
    const page = await context.newPage();

    await page.goto("/");
    expect(await page.evaluate((key) => localStorage.getItem(key), KEY)).toBe("LIGHT");
    expect(await recorded(page)).toMatchObject({ dcl: "dark", firstFrame: "dark" });
    await expect(switchOf(page)).toHaveAttribute("aria-pressed", "true");
  });
});
