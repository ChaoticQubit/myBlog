import { createHash } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./fixtures";

const EXPECTED_SHA = process.env.RESUME_E2E_SHA256;

test.describe("A08 résumé page and download", () => {
  test("the page shows the sample entries with their evidence links", async ({ page }) => {
    await page.goto("/resume");
    await expect(page.getByRole("heading", { level: 1, name: "Sample Person" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Roles" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Sample essay" })).toHaveAttribute(
      "href",
      "/writing/where-does-an-agent-wake-up",
    );
  });

  test("the download link exists only when /resume.pdf serves a PDF", async ({ page, request }) => {
    await page.goto("/resume");
    const link = page.getByRole("link", { name: "Download the PDF" });
    const response = await request.get("/resume.pdf");
    if (EXPECTED_SHA) await expect(link).toHaveCount(1);
    if (await link.count()) {
      await expect(link).toHaveAttribute("href", "/resume.pdf");
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toContain("application/pdf");
      const body = await response.body();
      expect(body.subarray(0, 5).toString()).toBe("%PDF-");
      if (EXPECTED_SHA) {
        expect(createHash("sha256").update(body).digest("hex")).toBe(EXPECTED_SHA);
      }
    } else {
      expect(response.status()).toBe(404);
    }
  });

  test("the PDF is not offered under a path that bypasses the active version", async ({
    request,
  }) => {
    for (const path of ["/resume-old.pdf", "/resumes/1.pdf", "/api/resume.pdf"]) {
      expect((await request.get(path)).status()).toBe(404);
    }
  });

  test("the page has no WCAG 2.2 AA violations", async ({ page }) => {
    await page.goto("/resume");
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(violations.map((violation) => violation.id)).toEqual([]);
  });
});
