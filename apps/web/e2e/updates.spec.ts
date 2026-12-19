import { expect, test } from "./fixtures";

const ESSAY = "/writing/the-second-life-of-a-saved-link";
const PASSAGE =
  "Sample paragraph one: the first view of the saved link stays on the page as written.";

test.describe("A09 changes of mind", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(ESSAY);
  });

  test("a notice near the title names the count and the latest date and jumps to the history", async ({
    page,
  }) => {
    const notice = page.locator(".update-notice");
    await expect(notice).toContainText("Changed since publication: 3 updates");
    await expect(notice).toContainText("Dec 14, 2026");
    const title = await page.locator(".reading-title").boundingBox();
    const box = await notice.boundingBox();
    expect(box && title && box.y > title.y && box.y - title.y < 300).toBe(true);
    await notice.getByRole("link", { name: "Read what changed" }).click();
    await expect(page).toHaveURL(/#changes_of_mind$/);
    await expect(page.getByRole("heading", { name: "Changes of mind" })).toBeInViewport();
  });

  test("the history runs oldest first and labels corrections and judgements", async ({ page }) => {
    const items = page.locator(".update-item");
    await expect(items).toHaveCount(3);
    expect(await items.evaluateAll((nodes) => nodes.map((node) => node.id))).toEqual([
      "update_sample-date-correction",
      "update_sample-scope-judgement",
      "update_sample-vanished-section",
    ]);
    expect(await page.locator(".update-label").allTextContents()).toEqual([
      "Correction",
      "Judgement",
      "Correction",
    ]);
    const judgement = items.nth(1);
    await expect(judgement).toContainText("What I thought then");
    await expect(judgement).toContainText("What I think now");
    await expect(judgement).toContainText("a small promise to come back");
    await expect(
      judgement.getByRole("link", { name: "https://example.com/sample-notes" }),
    ).toHaveAttribute("rel", "noopener noreferrer");
  });

  test("a link by the passage opens its update and the update links back; the paragraph stays", async ({
    page,
  }) => {
    await expect(page.getByText(PASSAGE)).toBeVisible();
    const mark = page.locator(".update-mark").getByRole("link");
    await expect(mark).toHaveCount(1);
    await expect(mark).toContainText("Judgement on 2026-12-10");
    await mark.click();
    await expect(page).toHaveURL(/#update_sample-scope-judgement$/);
    await expect(page.locator("#update_sample-scope-judgement")).toBeInViewport();
    await page.getByRole("link", { name: /Back to the passage: What a saved link keeps/ }).click();
    await expect(page).toHaveURL(/#what-a-saved-link-keeps$/);
    await expect(page.getByText(PASSAGE)).toBeVisible();
  });

  test("an update whose section vanished shows at article level, with no passage link", async ({
    page,
  }) => {
    const item = page.locator("#update_sample-vanished-section");
    await expect(item).toContainText("About the essay as a whole.");
    await expect(item.getByRole("link", { name: /Back to the passage/ })).toHaveCount(0);
    await expect(page.locator(".update-mark")).toHaveCount(1);
    await expect(page.getByRole("heading", { name: "Where it goes next" })).toBeVisible();
  });

  test("renders under the strict policy with script disabled and without a violation", async ({
    freshContext,
  }) => {
    const context = await freshContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    const response = await page.goto(ESSAY);
    const policy = response?.headers()["content-security-policy"] ?? "";
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("style-src 'self'");
    expect(policy).not.toContain("unsafe-inline");
    await expect(page.locator(".update-item")).toHaveCount(3);
    await page.locator(".update-mark a").click();
    await expect(page).toHaveURL(/#update_sample-scope-judgement$/);
    expect(await page.locator("[style]").count()).toBe(0);
  });

  test("an essay without updates has no notice or history", async ({ page }) => {
    await page.goto("/writing/one-markdown-file-five-exits");
    await expect(page.locator(".update-notice")).toHaveCount(0);
    await expect(page.locator(".update-history")).toHaveCount(0);
  });
});
