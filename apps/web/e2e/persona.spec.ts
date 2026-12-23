import { createHash } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const ESSAY = "/writing/where-does-an-agent-wake-up";
const ESSAY_SOURCE = /^\/writing\/where-does-an-agent-wake-up(#[\w-]+)?$/;
const OPENER = "Sample first line, set in the fixture settings.";
const SWITCHED_OFF = "http://localhost:3103";
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SLOW = "agent sample-hang";

test.beforeEach(async ({ context }, testInfo) => {
  const visitor = createHash("sha256")
    .update(`${testInfo.project.name}|${testInfo.title}`)
    .digest("hex")
    .slice(0, 24);
  await context.setExtraHTTPHeaders({ "x-forwarded-for": visitor });
});

const launcher = (page: Page) => page.getByRole("button", { name: /^Ask Arman · AI/ });
const anyLauncher = (page: Page) => page.locator(".persona-launcher");
const panel = (page: Page) => page.getByRole("complementary", { name: "Ask Arman · AI" });

function countRequests(page: Page): { count: () => number; bodies: unknown[] } {
  const seen = { n: 0, bodies: [] as unknown[] };
  page.on("request", (request) => {
    if (request.url().endsWith("/api/chat")) {
      seen.n += 1;
      seen.bodies.push(request.postDataJSON());
    }
  });
  return { count: () => seen.n, bodies: seen.bodies };
}

async function openPanel(page: Page, path = "/") {
  await page.goto(path);
  await launcher(page).click();
  await expect(panel(page)).toBeVisible();
}

async function ask(page: Page, question: string) {
  await panel(page).getByLabel("Your question").fill(question);
  await panel(page).getByRole("button", { name: "Send" }).click();
}

test.describe("the launcher", () => {
  test("never opens on its own and sends nothing while a visitor types", async ({ page }) => {
    const requests = countRequests(page);
    await page.goto("/");
    await page.waitForTimeout(1500);
    await expect(launcher(page)).toHaveAttribute("aria-expanded", "false");
    await expect(panel(page)).toHaveCount(0);
    await launcher(page).click();
    await panel(page).getByLabel("Your question").fill("agent");
    await page.waitForTimeout(500);
    expect(requests.count()).toBe(0);
  });

  test("steps aside while a footnote has focus and comes back", async ({ page }) => {
    await page.goto(ESSAY);
    await expect(launcher(page)).toBeVisible();
    await page.locator("a[data-footnote-ref]").first().focus();
    await expect(launcher(page)).toBeHidden();
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(launcher(page)).toBeVisible();
  });

  test("opens and closes from the keyboard and returns focus to the launcher", async ({ page }) => {
    await page.goto("/");
    await launcher(page).focus();
    await page.keyboard.press("Enter");
    await expect(panel(page)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Ask Arman · AI" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(panel(page).getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toBeHidden();
    await expect(launcher(page)).toBeFocused();
  });

  test("fits the viewport with the panel open", async ({ page }) => {
    await openPanel(page);
    const size = page.viewportSize();
    const box = await panel(page).boundingBox();
    const button = await anyLauncher(page).boundingBox();
    expect(size).not.toBeNull();
    expect(box).not.toBeNull();
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(size?.width ?? 0);
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(size?.height ?? 0);
    expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
    if ((size?.width ?? 0) > 640) {
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(button?.y ?? 0);
    }
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe("A12 answers with evidence", () => {
  test("shows the disclosure before the first send and answers with a dated, working source", async ({
    page,
  }) => {
    const requests = countRequests(page);
    await openPanel(page, ESSAY);
    await expect(panel(page).getByText("Before you send")).toBeVisible();
    await expect(panel(page).getByRole("link", { name: "Privacy" })).toHaveAttribute(
      "href",
      "/privacy",
    );
    await ask(page, "How does an agent wake up?");
    await expect(panel(page).getByText("Sample answer.")).toBeVisible();
    const source = panel(page)
      .locator(".persona-sources")
      .getByRole("link", { name: "Where does an agent wake up?" })
      .first();
    await expect(source).toHaveAttribute("href", ESSAY_SOURCE);
    expect(requests.bodies).toEqual([
      { question: "How does an agent wake up?", history: [], page: "where-does-an-agent-wake-up" },
    ]);
    await expect(panel(page).getByText("Before you send")).toHaveCount(0);
    const href = (await source.getAttribute("href")) ?? "";
    await source.click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    const anchor = href.split("#")[1];
    if (anchor !== undefined) await expect(page.locator(`[id="${anchor}"]`)).toHaveCount(1);
    await expect(
      page.getByRole("heading", { level: 1, name: "Where does an agent wake up?" }),
    ).toBeVisible();
  });

  test("the first line is the one from the site settings", async ({ page }) => {
    await openPanel(page);
    await expect(panel(page).locator(".persona-intro").first()).toHaveText(OPENER);
  });

  test("the page context is shown, removable, and then not sent", async ({ page }) => {
    const requests = countRequests(page);
    await openPanel(page, ESSAY);
    await expect(panel(page).getByText("This essay is part of the question.")).toBeVisible();
    await panel(page).getByRole("button", { name: "Remove this page" }).click();
    await expect(panel(page).getByText("This essay is part of the question.")).toHaveCount(0);
    await ask(page, "agent");
    await expect(panel(page).getByText("Sample answer.")).toBeVisible();
    expect(requests.bodies).toEqual([{ question: "agent", history: [], page: null }]);
  });

  test("an unknown personal detail abstains and leads to Contact", async ({ page }) => {
    await openPanel(page);
    await ask(page, "What is Arman's favourite colour?");
    await expect(panel(page).getByText(/I do not have approved material/)).toBeVisible();
    await expect(
      panel(page).locator(".persona-sources").getByRole("link", { name: "Contact" }),
    ).toHaveAttribute("href", "/contact");
  });

  test("a follow-up carries the earlier turns", async ({ page }) => {
    const requests = countRequests(page);
    await openPanel(page);
    await ask(page, "agent");
    await expect(panel(page).getByText("Sample answer.")).toBeVisible();
    await ask(page, "markdown");
    await expect(panel(page).getByText("Sample answer.")).toHaveCount(2);
    expect(requests.bodies[1]).toMatchObject({
      question: "markdown",
      history: [{ role: "visitor", text: "agent" }, { role: "assistant" }],
    });
  });
});

test.describe("moving between pages", () => {
  const follow = (page: Page) =>
    page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: "Writing" })
      .click();

  test("keeps the open panel and its conversation", async ({ page }) => {
    await openPanel(page);
    await ask(page, "agent");
    await expect(panel(page).getByRole("link").first()).toBeVisible();
    const said = await panel(page).innerText();
    await follow(page);
    await expect(page).toHaveURL(/\/writing$/);
    await expect(panel(page)).toBeVisible();
    await expect(anyLauncher(page)).toHaveAttribute("aria-expanded", "true");
    expect(await panel(page).innerText()).toContain(said.split("\n").at(2) as string);
    await expect(panel(page).getByRole("heading").first()).not.toBeFocused();
  });

  test("lets a running answer arrive, and Stop still works there", async ({ page }) => {
    const requests = countRequests(page);
    await openPanel(page);
    await ask(page, SLOW);
    await follow(page);
    await expect(page).toHaveURL(/\/writing$/);
    await panel(page).getByRole("button", { name: "Stop" }).click();
    await expect(panel(page).getByRole("button", { name: "Retry" })).toBeVisible();
    expect(requests.count()).toBe(1);
  });

  test("a followed source keeps the conversation beside the page it opens", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPanel(page);
    await ask(page, "agent");
    const source = panel(page).locator(".persona-sources a").first();
    const path = new URL((await source.getAttribute("href")) ?? "", page.url()).pathname;
    await source.click();
    await expect(page).toHaveURL((url) => url.pathname === path);
    await expect(panel(page).getByText("Sample answer.")).toBeVisible();
  });

  test("on a phone a followed source puts the panel away and keeps the conversation", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await openPanel(page);
    await ask(page, "agent");
    const source = panel(page).locator(".persona-sources a").first();
    const path = new URL((await source.getAttribute("href")) ?? "", page.url()).pathname;
    await source.click();
    await expect(page).toHaveURL((url) => url.pathname === path);
    await expect(panel(page)).toBeHidden();
    await launcher(page).click();
    await expect(panel(page).getByText("Sample answer.")).toBeVisible();
  });

  test("the rate limit's wait runs on over a followed link", async ({ page }) => {
    await page.clock.install();
    await openPanel(page);
    for (const n of [1, 2, 3]) {
      await ask(page, "agent");
      await expect(panel(page).getByText("Sample answer.")).toHaveCount(n);
    }
    await ask(page, "agent");
    const retry = panel(page).getByRole("button", { name: "Retry" });
    await expect(retry).toBeDisabled();
    await page.clock.fastForward("02:30");
    await follow(page);
    await expect(page).toHaveURL(/\/writing$/);
    await expect(retry).toBeDisabled();
    await page.clock.fastForward("03:00");
    await expect(retry).toBeEnabled();
  });

  test("the launcher comes back after Back takes a focused footnote away", async ({ page }) => {
    await page.goto("/writing");
    await page
      .getByRole("main")
      .getByRole("link", { name: "Where does an agent wake up?" })
      .click();
    await page.locator("a[data-footnote-ref]").first().focus();
    await expect(launcher(page)).toBeHidden();
    await page.goBack();
    await expect(page).toHaveURL(/\/writing$/);
    await expect(launcher(page)).toBeVisible();
  });
});

test.describe("A15 recovery", () => {
  test("Stop aborts the request and sends nothing more; Retry sends exactly one", async ({
    page,
  }) => {
    const requests = countRequests(page);
    await openPanel(page);
    await ask(page, SLOW);
    await expect(panel(page).getByRole("status")).toHaveText("Waiting for an answer.");
    await expect(panel(page).getByRole("button", { name: "Send" })).toBeDisabled();
    await panel(page).getByRole("button", { name: "Stop" }).click();
    await expect(panel(page).getByRole("status")).toHaveText("Stopped.");
    await page.waitForTimeout(800);
    expect(requests.count()).toBe(1);
    await panel(page).getByRole("button", { name: "Retry" }).click();
    await expect(panel(page).getByRole("button", { name: "Stop" })).toBeVisible();
    expect(requests.count()).toBe(2);
    expect(requests.bodies[1]).toEqual(requests.bodies[0]);
    await panel(page).getByRole("button", { name: "Stop" }).click();
    await expect(panel(page).getByRole("status")).toHaveText("Stopped.");
  });

  test("only one request runs per tab", async ({ page }) => {
    const requests = countRequests(page);
    await openPanel(page);
    await ask(page, SLOW);
    await panel(page).getByLabel("Your question").fill("another");
    await page.keyboard.press("Control+Enter");
    await page.waitForTimeout(500);
    expect(requests.count()).toBe(1);
    await panel(page).getByRole("button", { name: "Stop" }).click();
  });

  test("a timeout is readable, and nothing is resent without Retry", async ({ page }) => {
    const requests = countRequests(page);
    await openPanel(page);
    await ask(page, "agent sample-timeout");
    await expect(panel(page).getByText("The answer took too long.")).toBeVisible();
    await page.waitForTimeout(1500);
    expect(requests.count()).toBe(1);
    await panel(page).getByRole("button", { name: "Retry" }).click();
    await expect(panel(page).getByText("The answer took too long.")).toBeVisible();
    expect(requests.count()).toBe(2);
  });

  test("the rate limit shows the wait and blocks Send and Retry", async ({ page }) => {
    const requests = countRequests(page);
    await openPanel(page);
    for (const n of [1, 2, 3]) {
      await ask(page, "agent");
      await expect(panel(page).getByText("Sample answer.")).toHaveCount(n);
    }
    await ask(page, "agent");
    await expect(
      panel(page).getByText("Too many questions for now. Try again in about 5 minutes."),
    ).toBeVisible();
    await expect(panel(page).getByRole("button", { name: "Retry" })).toBeDisabled();
    await panel(page).getByLabel("Your question").fill("agent");
    await expect(panel(page).getByRole("button", { name: "Send" })).toBeDisabled();
    expect(requests.count()).toBe(4);
  });

  test("with the service off the launcher says so and search and contact stay", async ({
    page,
  }) => {
    await openPanel(page);
    await ask(page, "agent sample-down");
    await expect(anyLauncher(page)).toHaveText("Ask Arman · AI (unavailable)");
    const notice = panel(page).locator(".persona-notice");
    await expect(notice.getByRole("link", { name: "search" })).toHaveAttribute("href", "/search");
    await expect(notice.getByRole("link", { name: "Contact" })).toHaveAttribute("href", "/contact");
    await expect(panel(page).getByLabel("Your question")).toHaveCount(0);
    await page.reload();
    await expect(anyLauncher(page)).toHaveText("Ask Arman · AI");
    await expect(panel(page)).toHaveCount(0);
  });

  test("Clear empties the panel, nothing is stored, and a reload shows no history", async ({
    page,
  }) => {
    await openPanel(page);
    await ask(page, "agent");
    await expect(panel(page).getByText("Sample answer.")).toBeVisible();
    const stored = () =>
      page.evaluate(() => ({
        local: window.localStorage.length,
        session: window.sessionStorage.length,
      }));
    expect(await stored()).toEqual({ local: 0, session: 0 });
    await panel(page).getByRole("button", { name: "Clear conversation" }).click();
    await expect(panel(page).locator(".persona-turn")).toHaveCount(0);
    await expect(panel(page).getByText("Before you send")).toBeVisible();
    await ask(page, "markdown");
    await expect(panel(page).getByText("Sample answer.")).toBeVisible();
    await page.reload();
    await launcher(page).click();
    await expect(panel(page).locator(".persona-turn")).toHaveCount(0);
  });

  test("Close during a request aborts it", async ({ page }) => {
    const requests = countRequests(page);
    await openPanel(page);
    await ask(page, SLOW);
    await panel(page).getByRole("button", { name: "Close" }).click();
    await expect(panel(page)).toBeHidden();
    await launcher(page).click();
    await expect(panel(page).getByRole("status")).toHaveText("Stopped.");
    expect(requests.count()).toBe(1);
  });
});

test.describe("accessibility", () => {
  for (const theme of ["dark", "light"] as const) {
    test(`axe WCAG 2.2 AA with the panel open, answered, in ${theme}`, async ({ page }) => {
      await openPanel(page, ESSAY);
      const toggle = page.getByRole("button", { name: "Dark mode" });
      if (((await toggle.getAttribute("aria-pressed")) === "true") !== (theme === "dark")) {
        await toggle.click();
      }
      const scan = async () => {
        const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
        return violations.map((v) => ({
          id: v.id,
          nodes: v.nodes.map((n) => n.target.join(" ")),
        }));
      };
      expect(await scan()).toEqual([]);
      await ask(page, "agent");
      await expect(panel(page).getByText("Sample answer.")).toBeVisible();
      expect(await scan()).toEqual([]);
      await ask(page, "agent sample-down");
      await expect(anyLauncher(page)).toHaveText("Ask Arman · AI (unavailable)");
      expect(await scan()).toEqual([]);
    });
  }
});

test.describe("switched off and made live", () => {
  test.use({ baseURL: SWITCHED_OFF });

  test("the chat refuses before the pages are rebuilt, and says so", async ({ page }) => {
    await openPanel(page);
    await ask(page, "agent");
    await expect(anyLauncher(page)).toHaveText("Ask Arman · AI (unavailable)");
    await expect(panel(page).getByText("Sample answer.")).toHaveCount(0);
  });
});
