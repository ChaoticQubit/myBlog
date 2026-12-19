import { expect, test } from "./fixtures";

const SLUG = "where-does-an-agent-wake-up";
const ESSAY = `/writing/${SLUG}`;
const SHA = "530398b55ea0a82d34f536fed7d9ca768bbbf490";
const PIN = `https://github.com/ChaoticQubit/troupekit/blob/${SHA}/crates/troupekit/examples/kill_resume.rs#L180-L186`;
const NARROW_MAX = 600;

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

  test("the footnote link and its back reference work", async ({ page }) => {
    const reference = page.locator("a[data-footnote-ref]");
    const refHref = await reference.getAttribute("href");
    expect(refHref).toMatch(/^#/);
    await reference.click();
    await expect(page).toHaveURL(new RegExp(`${refHref}$`));
    const note = page.locator(`[id="${refHref?.slice(1)}"]`);
    await expect(note).toBeVisible();

    const back = note.locator("a[data-footnote-backref]");
    const backHref = await back.getAttribute("href");
    expect(backHref).toMatch(/^#/);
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
