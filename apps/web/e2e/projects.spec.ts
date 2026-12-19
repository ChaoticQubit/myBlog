import { expect, test } from "./fixtures";

const ORDERED = ["troupekit", "MD2X", "sift", "fourth-sample"];
const ABSENT = ["hidden-sample", "unknown-sample", "withdrawn-sample"];

test.describe("projects from curated data", () => {
  test("home lists featured projects first, then fills to three in owner order", async ({
    page,
  }) => {
    await page.goto("/");
    const names = page.locator(".note-list .note-name");
    await expect(names).toHaveText(["fourth-sample", "troupekit", "MD2X"]);
    await expect(page.getByText("sift")).toHaveCount(0);
  });

  test("the index lists every public project in order", async ({ page }) => {
    await page.goto("/projects");
    await expect(page.locator(".note-list .note-name")).toHaveText(ORDERED);
  });

  test("a hidden, withdrawn or unverified project is absent everywhere", async ({
    page,
    request,
  }) => {
    for (const path of ["/", "/projects"]) {
      await page.goto(path);
      for (const slug of ABSENT)
        await expect(page.locator(`a[href="/projects/${slug}"]`)).toHaveCount(0);
    }
    for (const slug of ABSENT) expect((await request.get(`/projects/${slug}`)).status()).toBe(404);
  });

  test("a project page renders text and only https links", async ({ page }) => {
    await page.goto("/projects/troupekit");
    await expect(page.getByRole("heading", { level: 1, name: "troupekit" })).toBeVisible();
    await expect(page.getByText("<b>markup</b>")).toBeVisible();
    const hrefs = await page
      .locator("article a")
      .evaluateAll((a) => a.map((n) => (n as HTMLAnchorElement).href));
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) expect(href.startsWith("https://")).toBe(true);
  });

  test("a renamed repository keeps its site slug", async ({ page }) => {
    await page.goto("/projects/md2x");
    await expect(page.getByRole("heading", { level: 1, name: "MD2X" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Repository" })).toHaveAttribute(
      "href",
      "https://github.com/example/md2x-renamed",
    );
  });

  test("the pages keep a strict CSP", async ({ page }) => {
    for (const path of ["/projects", "/projects/sift"]) {
      const response = await page.goto(path);
      const csp = response?.headers()["content-security-policy"] ?? "";
      expect(csp).toContain("script-src 'self'");
      expect(csp).not.toContain("unsafe-inline");
    }
  });
});
