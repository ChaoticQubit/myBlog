import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page, Route } from "@playwright/test";
import { expect, test } from "./fixtures";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const THEMES = ["dark", "light"] as const;
const KEYWORD_NOTE = /only the words you typed are matched/;

type Result = { kind: string; title: string; url: string; snippet: string; date: string | null };

function sample(n: number): Result {
  return {
    kind: "essay",
    title: `Sample result ${n}`,
    url: `/writing/sample-result-${n}`,
    snippet: `Sample snippet number ${n}.`,
    date: "2026-03-04",
  };
}

async function reply(route: Route, body: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: "application/json; charset=utf-8",
    body: JSON.stringify(body),
  });
}

function pageField(page: Page): Locator {
  return page.getByRole("main").getByRole("searchbox", { name: "Search the site" });
}

function dialogOf(page: Page): Locator {
  return page.getByRole("dialog", { name: "Search" });
}

async function openDialog(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Search" }).click();
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function setTheme(page: Page, theme: (typeof THEMES)[number]) {
  const button = page.getByRole("button", { name: "Dark mode" });
  const dark = (await button.getAttribute("aria-pressed")) === "true";
  if ((theme === "dark") !== dark) await button.click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
}

async function axe(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  return violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    nodes: violation.nodes.map((node) => node.target.join(" ")),
  }));
}

test.describe("the /search page", () => {
  test("is a noindex shell that says what to do before anything is typed", async ({ page }) => {
    const response = await page.goto("/search");
    expect(response?.status()).toBe(200);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await expect(page.getByRole("heading", { level: 1, name: "Search" })).toBeVisible();
    await expect(page.getByRole("status")).toContainText("Type to search");
  });

  test("A11: a project name, a typo and an essay word find the published pages", async ({
    page,
  }) => {
    await page.goto("/search?q=troupekit");
    const links = page.getByRole("main").getByRole("link");
    await expect(links.filter({ hasText: /troupekit/i }).first()).toHaveAttribute(
      "href",
      "/projects/troupekit",
    );
    await expect(page.getByRole("status")).toContainText("Results for \u201ctroupekit\u201d");

    await pageField(page).fill("troupkit");
    await expect(page).toHaveURL(/\/search\?q=troupkit$/);
    await expect(page.locator('a[href="/projects/troupekit"]').first()).toBeVisible();

    await pageField(page).fill("agent");
    await expect(
      page.locator('a.search-hit-link[href^="/writing/where-does-an-agent-wake-up"]').first(),
    ).toBeVisible();
  });

  test("A11: keyword fallback is stated, and no total is ever shown", async ({ page }) => {
    await page.goto("/search?q=md2x");
    await expect(page.locator('a.search-hit-link[href="/projects/md2x"]')).toBeVisible();
    await expect(page.getByRole("status")).toContainText(KEYWORD_NOTE);
    await expect(page.getByRole("main")).not.toContainText(/\d+\s+(results?|matches|hits)/i);
  });

  test("A11: a draft that was never published has no result and no snippet", async ({ page }) => {
    await page.goto("/search?q=A%20sample%20draft%20that%20must%20never%20publish");
    await expect(page.getByRole("status")).toContainText("Nothing matched");
    await expect(page.locator("a.search-hit-link")).toHaveCount(0);
  });

  test("no results is stated politely", async ({ page }) => {
    await page.goto("/search?q=zzzzqqqqxxxx");
    const status = page.getByRole("status");
    await expect(status).toContainText("Nothing matched \u201czzzzqqqqxxxx\u201d");
    await expect(status).toHaveAttribute("aria-live", "polite");
  });

  test("a hybrid answer does not show the keyword note", async ({ page }) => {
    await page.route("**/api/search?**", (route) =>
      reply(route, { mode: "hybrid", results: [sample(1)], next: null }),
    );
    await page.goto("/search?q=anything");
    await expect(page.getByRole("link", { name: "Sample result 1" })).toBeVisible();
    await expect(page.getByText("4 Mar 2026")).toBeVisible();
    await expect(page.getByRole("status")).not.toContainText(KEYWORD_NOTE);
  });

  test("an unavailable API says so and Try again recovers", async ({ page }) => {
    let calls = 0;
    await page.route("**/api/search?**", (route) => {
      calls += 1;
      return calls === 1
        ? reply(route, { error: "unavailable" }, 503)
        : reply(route, { mode: "hybrid", results: [sample(1)], next: null });
    });
    await page.goto("/search?q=anything");
    await expect(page.getByRole("status")).toContainText("Search is unavailable right now");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("link", { name: "Sample result 1" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  });

  test("a network failure and a malformed answer are the same error", async ({ page }) => {
    await page.route("**/api/search?**", (route) => route.abort());
    await page.goto("/search?q=anything");
    await expect(page.getByRole("status")).toContainText("Search is unavailable right now");
    await page.unroute("**/api/search?**");
    await page.route("**/api/search?**", (route) => reply(route, { mode: "other" }));
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("status")).toContainText("Search is unavailable right now");
  });

  test("Show more appends the next page and moves focus to its first result", async ({ page }) => {
    await page.route("**/api/search?**", (route) => {
      const more = new URL(route.request().url()).searchParams.get("cursor") === "10";
      return reply(
        route,
        more
          ? { mode: "hybrid", results: [sample(11)], next: null }
          : { mode: "hybrid", results: [sample(1), sample(2)], next: "10" },
      );
    });
    await page.goto("/search?q=anything");
    await expect(page.getByRole("link", { name: "Sample result 2" })).toBeVisible();
    await page.getByRole("button", { name: "Show more" }).click();
    await expect(page.getByRole("link", { name: "Sample result 11" })).toBeFocused();
    await expect(page.getByRole("link", { name: "Sample result 1", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(0);
  });

  test("a result link never leaves the site", async ({ page }) => {
    await page.route("**/api/search?**", (route) =>
      reply(route, {
        mode: "hybrid",
        results: [{ ...sample(1), url: "https://elsewhere.test/" }],
        next: null,
      }),
    );
    await page.goto("/search?q=anything");
    await expect(page.getByRole("status")).toContainText("Search is unavailable right now");
    await expect(page.locator("a.search-hit-link")).toHaveCount(0);
  });

  for (const theme of THEMES) {
    test(`axe WCAG 2.2 AA on /search with results in ${theme}`, async ({ page }) => {
      await page.goto("/search?q=troupekit");
      await expect(page.locator("a.search-hit-link").first()).toBeVisible();
      await setTheme(page, theme);
      expect(await axe(page)).toEqual([]);
    });

    test(`axe WCAG 2.2 AA on /search in the unavailable state in ${theme}`, async ({ page }) => {
      await page.route("**/api/search?**", (route) => reply(route, { error: "unavailable" }, 503));
      await page.goto("/search?q=anything");
      await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
      await setTheme(page, theme);
      expect(await axe(page)).toEqual([]);
    });
  }
});

test.describe("the search dialog", () => {
  test("A02: the button opens it by keyboard, Escape closes it and focus returns", async ({
    page,
  }) => {
    await page.goto("/");
    const button = page.getByRole("button", { name: "Search" });
    await button.focus();
    await page.keyboard.press("Enter");
    const dialog = dialogOf(page);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("searchbox")).toBeFocused();
    await page.keyboard.type("troupekit");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(button).toBeFocused();
  });

  test("A02: Ctrl or Cmd with K opens it, and ordinary typing does not", async ({ page }) => {
    await page.goto("/writing");
    await page.keyboard.type("k/");
    await page.keyboard.press("Shift+K");
    await expect(dialogOf(page)).toBeHidden();
    await page.keyboard.press("Control+K");
    await expect(dialogOf(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialogOf(page)).toBeHidden();
    await page.keyboard.press("Meta+K");
    await expect(dialogOf(page)).toBeVisible();
  });

  test("A02: focus stays inside while it is open and the backdrop closes it", async ({ page }) => {
    await page.goto("/");
    const dialog = await openDialog(page);
    await dialog.getByRole("searchbox").fill("troupekit");
    await expect(dialog.locator("a.search-hit-link").first()).toBeVisible();
    for (let step = 0; step < 8; step += 1) {
      await page.keyboard.press("Tab");
      const held = await page.evaluate(
        () =>
          document.activeElement === document.body ||
          document.activeElement?.closest("dialog.search-dialog") != null,
      );
      expect(held, `tab ${step + 1}`).toBe(true);
    }
    await page.mouse.click(2, 2);
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: "Search" })).toBeFocused();
  });

  test("opening a result keeps the query for the next opening", async ({ page }) => {
    await page.goto("/");
    const dialog = await openDialog(page);
    await dialog.getByRole("searchbox").fill("troupekit");
    const first = dialog.locator("a.search-hit-link").first();
    const target = await first.getAttribute("href");
    await first.click();
    await expect(page).toHaveURL(new RegExp(`${target}$`));
    await expect(dialog).toBeHidden();
    await openDialog(page);
    await expect(dialog.getByRole("searchbox")).toHaveValue("troupekit");
  });

  test("arrows walk the results, Enter in the field follows the first one", async ({ page }) => {
    await page.goto("/");
    const dialog = await openDialog(page);
    const field = dialog.getByRole("searchbox");
    await field.fill("sample");
    const links = dialog.locator("a.search-hit-link");
    await expect(links.first()).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(links.first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(links.nth(1)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect(field).toBeFocused();
    const first = await links.first().getAttribute("href");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${first?.replace(/\//g, "\\/")}$`));
    await expect(dialog).toBeHidden();
  });

  test("Enter on a focused result follows it and closes the dialog", async ({ page }) => {
    await page.goto("/");
    const dialog = await openDialog(page);
    await dialog.getByRole("searchbox").fill("troupekit");
    await expect(dialog.locator("a.search-hit-link").first()).toBeVisible();
    await page.keyboard.press("ArrowDown");
    const target = await page.evaluate(() => document.activeElement?.getAttribute("href") ?? "");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${target.replace(/\//g, "\\/")}$`));
    await expect(dialog).toBeHidden();
  });

  test("it states keyword fallback, no results and errors, and links to the page", async ({
    page,
  }) => {
    await page.goto("/");
    const dialog = await openDialog(page);
    const field = dialog.getByRole("searchbox");
    const status = dialog.getByRole("status");
    await expect(status).toContainText("Type to search");
    await field.fill("troupekit");
    await expect(status).toContainText(KEYWORD_NOTE);
    await expect(dialog.getByRole("link", { name: "Open the search page" })).toHaveAttribute(
      "href",
      "/search?q=troupekit",
    );
    await field.fill("zzzzqqqqxxxx");
    await expect(status).toContainText("Nothing matched");
    await page.route("**/api/search?**", (route) => reply(route, { error: "unavailable" }, 503));
    await field.fill("something else");
    await expect(status).toContainText("Search is unavailable right now");
    await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
    await field.fill("");
    await expect(status).toContainText("Type to search");
  });

  test("it fits the viewport", async ({ page, viewport }) => {
    await page.goto("/");
    const dialog = await openDialog(page);
    await dialog.getByRole("searchbox").fill("troupekit");
    await expect(dialog.locator("a.search-hit-link").first()).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport?.width ?? 0);
  });

  for (const theme of THEMES) {
    test(`axe WCAG 2.2 AA with the dialog open in ${theme}`, async ({ page }) => {
      await page.goto("/");
      await setTheme(page, theme);
      const dialog = await openDialog(page);
      await dialog.getByRole("searchbox").fill("troupekit");
      await expect(dialog.locator("a.search-hit-link").first()).toBeVisible();
      expect(await axe(page)).toEqual([]);
    });
  }
});

test("an essay, a project and a shelf entry are found and open the right page", async ({
  page,
}) => {
  const cases = [
    ["agent wake", "Where does an agent wake up?", "Where does an agent wake up?"],
    ["troupekit", "troupekit", "troupekit"],
    ["Sample film", "Sample film", "Shelf"],
  ] as const;
  for (const [query, hit, heading] of cases) {
    await page.goto(`/search?q=${encodeURIComponent(query)}`);
    const link = page.locator("a.search-hit-link", { hasText: hit }).first();
    const href = (await link.getAttribute("href")) ?? "";
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    const anchor = href.split("#")[1];
    if (anchor !== undefined) await expect(page.locator(`[id="${anchor}"]`)).toHaveCount(1);
  }
});

test.describe("switched off and made live", () => {
  test.use({ baseURL: "http://localhost:3103" });

  test("search refuses before the pages are rebuilt, and says so", async ({ page }) => {
    const response = await page.request.get("/api/search?q=troupekit");
    expect(response.status()).toBe(503);
    expect(await response.text()).toBe('{"error":"unavailable"}');
    await page.goto("/");
    const dialog = await openDialog(page);
    await dialog.getByRole("searchbox").fill("troupekit");
    await expect(dialog.getByRole("status")).toContainText("Search is unavailable right now");
    await expect(dialog.locator("a.search-hit-link")).toHaveCount(0);
  });
});

test("the 404 page links to search", async ({ page }) => {
  const response = await page.goto("/no-such-page");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("main").getByRole("link", { name: "search" })).toHaveAttribute(
    "href",
    "/search",
  );
});
