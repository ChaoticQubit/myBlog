import { expect, test } from "./fixtures";

test.describe("A09 unfinished shelf", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/unfinished");
  });

  test("shows the published sample and never the hidden one", async ({ page }) => {
    await expect(page.getByRole("heading", { level: 1, name: "Unfinished" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Sample paused experiment" })).toBeVisible();
    await expect(page.getByText("Sample hidden experiment")).toHaveCount(0);
    await expect(page.getByText("what would a private note look like")).toHaveCount(0);
    expect(await page.content()).not.toContain("sample-hidden-experiment");
  });

  test("shows the editorial date apart from GitHub activity", async ({ page }) => {
    const entry = page.getByRole("article", { name: "Sample paused experiment" });
    await expect(entry.getByText("Last touched (editorial date)")).toBeVisible();
    await expect(entry.locator("time")).toHaveAttribute("datetime", "2026-11-20");
    await expect(page.getByText("not read from GitHub")).toBeVisible();
  });

  test("a resumed entry links its project page by slug", async ({ page }) => {
    const entry = page.getByRole("article", { name: "Sample paused experiment" });
    await expect(entry.getByText("Resumed", { exact: true })).toBeVisible();
    await expect(
      entry.getByRole("link", { name: "Read about the current project" }),
    ).toHaveAttribute("href", "/projects/troupekit");
  });

  test("a hidden entry has no page of its own", async ({ request }) => {
    const missing = await request.get("/unfinished/sample-hidden-experiment");
    expect(missing.status()).toBe(404);
  });
});
