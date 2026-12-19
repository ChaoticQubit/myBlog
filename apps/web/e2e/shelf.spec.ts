import { expect, test } from "./fixtures";

test.describe("the shelf", () => {
  test("home shows the current entries from the media log", async ({ page }) => {
    await page.goto("/");
    const shelf = page.locator("section.shelf");
    await expect(shelf.getByText("Sample book")).toBeVisible();
    await expect(shelf.getByText("Sample film")).toBeVisible();
    await expect(shelf.getByText("Sample game")).toBeVisible();
  });

  test("/shelf lists public entries and never a private one", async ({ page }) => {
    await page.goto("/shelf");
    await expect(page.getByRole("heading", { level: 1, name: "Shelf" })).toBeVisible();
    await expect(page.getByText("Sample finished book")).toBeVisible();
    await expect(page.getByText("Sample private game")).toHaveCount(0);
  });

  test("notes render as text and only https links are anchors", async ({ page }) => {
    await page.goto("/shelf");
    await expect(page.getByText("<b>text</b>")).toBeVisible();
    const hrefs = await page
      .locator("article a")
      .evaluateAll((a) => a.map((n) => (n as HTMLAnchorElement).href));
    expect(hrefs).toEqual(["https://example.com/book"]);
  });
});
