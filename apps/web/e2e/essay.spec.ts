import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const SLUG = "where-does-an-agent-wake-up";
const ESSAY = `/writing/${SLUG}`;
const SHA = "530398b55ea0a82d34f536fed7d9ca768bbbf490";
const PIN = `https://github.com/ChaoticQubit/troupekit/blob/${SHA}/crates/troupekit/examples/kill_resume.rs#L180-L186`;
const NARROW_MAX = 600;
const WIDE_MIN = 1200;

test.describe("A03 pinned essay", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(ESSAY);
  });

  test("primary pin and commit links are exact and the full SHA is selectable", async ({
    page,
  }) => {
    const aside = page.getByRole("complementary", { name: "Saved with this essay" });
    const pin = aside.getByRole("link", { name: "Open these lines on GitHub" });
    await expect(pin).toHaveAttribute("href", PIN);
    const commit = aside.getByRole("link", { name: "Open the commit" });
    expect(await commit.getAttribute("href")).toMatch(new RegExp(`/commit/${SHA}$`));

    await aside.getByText("Full commit SHA").click();
    const full = aside.locator(".session-full-sha code");
    await expect(full).toHaveText(SHA);
    expect(await full.evaluate((node) => getComputedStyle(node).userSelect)).not.toBe("none");
    await full.dblclick();
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).toBe(SHA);
  });

  test("Just the essay hides the aside and Show context restores it in place", async ({ page }) => {
    const aside = page.locator("#session");
    const url = page.url();

    await page.getByRole("button", { name: "Just the essay" }).click();
    await expect(aside).toBeHidden();
    const restore = page.getByRole("button", { name: "Show context" });
    await expect(restore).toBeFocused();
    expect(page.url()).toBe(url);

    const target = await page.evaluate(() => {
      const room = document.documentElement.scrollHeight - window.innerHeight;
      const top = Math.max(0, Math.min(120, room));
      window.scrollTo({ top, behavior: "instant" });
      return window.scrollY;
    });

    await restore.click();
    await expect(aside).toBeVisible();
    const hide = page.getByRole("button", { name: "Just the essay" });
    await expect(hide).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(target);

    await hide.click();
    await expect(aside).toBeHidden();
    await expect(page.getByRole("button", { name: "Show context" })).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(target);
    expect(page.url()).toBe(url);
  });

  test("on a phone the Sources and session link reaches the aside", async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 0) > NARROW_MAX, "phone width only");
    const aside = page.locator("#session");
    await expect(aside).not.toBeInViewport();
    await page.getByRole("link", { name: "Sources and session" }).click();
    await expect(page).toHaveURL(/#session$/);
    await expect(aside).toBeInViewport();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  });

  test("the footnote list links back to its reference", async ({ page }) => {
    const note = page.locator("#user-content-fn-restart");
    const back = note.locator("a[data-footnote-backref]");
    const backHref = await back.getAttribute("href");
    expect(backHref).toMatch(/^#/);
    await note.scrollIntoViewIfNeeded();
    await back.click();
    await expect(page).toHaveURL(new RegExp(`${backHref}$`));
    await expect(page.locator(`[id="${backHref?.slice(1)}"]`)).toBeInViewport();
  });

  test("highlighted code is colored apart from plain code text in both themes", async ({
    page,
  }) => {
    for (const theme of ["dark", "light"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      const keyword = page.locator("pre .tok-keyword").first();
      const plain = page.locator("pre .line > span:not([class])").first();
      await expect(keyword).toBeVisible();
      const [coloured, base] = await Promise.all([
        keyword.evaluate((node) => getComputedStyle(node).color),
        plain.evaluate((node) => getComputedStyle(node).color),
      ]);
      expect(coloured, theme).not.toBe(base);
    }
  });

  test("a draft essay is never built and returns HTTP 404", async ({ page, request }) => {
    const response = await page.goto("/writing/a-sample-draft-never-published");
    expect(response?.status()).toBe(404);
    const home = await request.get("/");
    expect(await home.text()).not.toContain("a-sample-draft-never-published");
  });

  test("an unknown slug returns HTTP 404", async ({ page }) => {
    const response = await page.goto("/writing/no-such-essay");
    expect(response?.status()).toBe(404);
  });
});

const sourceRef = (page: Page) => page.locator('a[data-footnote-ref][href$="fn-restart"]');
const compareRef = (page: Page) => page.locator('a[data-footnote-ref][href$="fn-layouts"]');
const panel = (page: Page) => page.locator("#note-panel");

async function openEssayReady(page: Page) {
  await page.goto(ESSAY);
  await expect(page.locator('[data-notes="enhanced"]')).toBeAttached();
}

async function boxOf(locator: ReturnType<Page["locator"]>) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("expected a visible box");
  return box;
}

function overlaps(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test.describe("A10 working footnotes with a mouse", () => {
  test.beforeEach(async ({ page }) => {
    await openEssayReady(page);
  });

  test("a source note shows the file, lines, commit, GitHub link and a way back", async ({
    page,
  }) => {
    await sourceRef(page).click();
    const note = panel(page);
    await expect(note).toBeVisible();
    await expect(note).toContainText("kill_resume.rs");
    await expect(note).toContainText("lines 180-186");
    await expect(note).toContainText(SHA.slice(0, 7));
    await expect(note).toContainText("Inspect the two worker processes");
    await expect(note.getByRole("link", { name: "Open these lines on GitHub" })).toHaveAttribute(
      "href",
      PIN,
    );
    await expect(sourceRef(page)).toHaveAttribute("aria-expanded", "true");

    await note.getByRole("link", { name: "Back to the text" }).click();
    await expect(note).toHaveCount(0);
    await expect(sourceRef(page)).toBeFocused();
    await expect(sourceRef(page)).toHaveAttribute("aria-expanded", "false");
  });

  test("the close button closes it and nothing needs hover", async ({ page }) => {
    await sourceRef(page).click();
    await panel(page).getByRole("button", { name: "Close note" }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(sourceRef(page)).toBeFocused();
  });

  test("the browser's back and forward buttons close and reopen the note", async ({ page }) => {
    await sourceRef(page).click();
    await expect(page).toHaveURL(/#note-restart$/);
    await page.goBack();
    await expect(panel(page)).toHaveCount(0);
    await page.goForward();
    await expect(panel(page)).toBeVisible();
  });

  test("a link to #note-restart opens that note on load", async ({ page }) => {
    await page.goto("/");
    await page.goto(`${ESSAY}#note-restart`);
    await expect(panel(page)).toContainText("kill_resume.rs");
  });

  test("opening a second note closes the first, so notes never stack", async ({ page }) => {
    await sourceRef(page).click();
    await compareRef(page).click();
    await expect(panel(page)).toHaveCount(1);
    await expect(panel(page)).toContainText("The same job graph, two layouts");
  });

  test("an output comparison switches between two captioned outputs and keeps its text", async ({
    page,
  }) => {
    await compareRef(page).click();
    const note = panel(page);
    await expect(note).toContainText("Print drops the margin and keeps the step order");
    await expect(note.getByText("Wide layout with the margin open.")).toBeVisible();
    await expect(note.getByText("Narrow layout, one step per line.")).toBeHidden();
    await note.getByRole("button", { name: "Print" }).click();
    await expect(note.getByText("Narrow layout, one step per line.")).toBeVisible();
    await expect(note.getByText("Wide layout with the margin open.")).toBeHidden();
    await expect(note.getByRole("button", { name: "Print" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  test("beside the open margin the note sits in the gutter and covers no text", async ({
    page,
  }) => {
    test.skip((page.viewportSize()?.width ?? 0) < WIDE_MIN, "the margin needs a wide screen");
    await page.getByRole("button", { name: "Just the essay" }).click();
    await sourceRef(page).click();
    const note = await boxOf(panel(page));
    const body = await boxOf(page.locator(".prose-html"));
    expect(note.x).toBeGreaterThanOrEqual(body.x + body.width - 1);
    for (const paragraph of await page.locator(".prose-html > p").all()) {
      expect(overlaps(note, await boxOf(paragraph))).toBe(false);
    }
  });

  test("when the margin is occupied the note opens inline and covers no text", async ({ page }) => {
    await sourceRef(page).click();
    const note = await boxOf(panel(page));
    const aside = await boxOf(page.getByRole("complementary", { name: "Saved with this essay" }));
    expect(overlaps(note, aside)).toBe(false);
    for (const paragraph of await page.locator(".prose-html > p").all()) {
      expect(overlaps(note, await boxOf(paragraph))).toBe(false);
    }
    const width = page.viewportSize()?.width ?? 0;
    expect(note.x + note.width).toBeLessThanOrEqual(width);
  });
});

test.describe("A10 working footnotes with the keyboard", () => {
  test.beforeEach(async ({ page }) => {
    await openEssayReady(page);
  });

  test("Enter opens, Tab reaches the note's links, Escape closes and returns focus", async ({
    page,
  }) => {
    await sourceRef(page).focus();
    await page.keyboard.press("Enter");
    await expect(panel(page)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      panel(page).getByRole("link", { name: "Open these lines on GitHub" }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect(sourceRef(page)).toBeFocused();
  });

  test("Space opens and Space on the same reference closes", async ({ page }) => {
    await compareRef(page).focus();
    await page.keyboard.press("Space");
    await expect(panel(page)).toBeVisible();
    await compareRef(page).focus();
    await page.keyboard.press("Space");
    await expect(panel(page)).toHaveCount(0);
  });

  test("the switch in a comparison works from the keyboard", async ({ page }) => {
    await compareRef(page).focus();
    await page.keyboard.press("Enter");
    await panel(page).getByRole("button", { name: "Print" }).focus();
    await page.keyboard.press("Enter");
    await expect(panel(page).getByText("Narrow layout, one step per line.")).toBeVisible();
  });
});

test.describe("A10 working footnotes by touch", () => {
  test.use({ hasTouch: true });

  test("a tap opens the note and a tap on the close button closes it", async ({ page }) => {
    await openEssayReady(page);
    await sourceRef(page).tap();
    await expect(panel(page)).toBeVisible();
    const target = await boxOf(sourceRef(page));
    expect(target.width).toBeGreaterThanOrEqual(24);
    expect(target.height).toBeGreaterThanOrEqual(24);
    await panel(page).getByRole("button", { name: "Close note" }).tap();
    await expect(panel(page)).toHaveCount(0);
  });
});

test.describe("A10 working footnotes without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("every note stays readable with its reference, explanation, evidence and return link", async ({
    page,
  }) => {
    await page.goto(ESSAY);
    const blocks = page.locator(".fn-blocks");
    await expect(blocks).toBeVisible();
    await expect(blocks.getByRole("link", { name: "Open these lines on GitHub" })).toHaveAttribute(
      "href",
      PIN,
    );
    await expect(blocks.getByText("Wide layout with the margin open.")).toBeVisible();
    await expect(blocks.getByText("Narrow layout, one step per line.")).toBeVisible();
    await expect(blocks.getByText("Print drops the margin and keeps the step order")).toBeVisible();
    await expect(page.locator("#user-content-fn-restart")).toContainText("Inspect the two worker");
    await expect(page.locator("#user-content-fn-layouts")).toContainText("Compare the browser");

    await blocks.getByRole("link", { name: "Back to the text" }).first().click();
    await expect(page).toHaveURL(/#user-content-fnref-restart$/);
  });

  test("a reference jumps to its ordinary footnote", async ({ page }) => {
    await page.goto(ESSAY);
    await sourceRef(page).click();
    await expect(page).toHaveURL(/#user-content-fn-restart$/);
    await expect(page.locator("#user-content-fn-restart")).toBeInViewport();
  });
});
