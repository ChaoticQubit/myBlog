import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./fixtures";

const EMPTY = process.env.E2E_PROFILE === "empty";
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const PLACEHOLDER = /lorem|todo|coming soon|placeholder|your name here/i;

if (EMPTY) {
  test.describe("with no profile supplied", () => {
    test("/ names the site and shows no invented profile", async ({ page }) => {
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("My site");
      await expect(page.getByRole("main")).not.toContainText("Sample Person");
      await expect(page.getByRole("button", { name: "Search" })).toHaveCount(0);
      await expect(page.locator(".persona-launcher")).toHaveCount(0);
      await expect(page.locator(".bio")).toHaveText("Nothing has been published here yet.");
    });
    for (const path of ["/about", "/contact"]) {
      test(`${path} is a 404 with no invented content`, async ({ page }) => {
        const response = await page.goto(path);
        expect(response?.status()).toBe(404);
        await expect(page.getByRole("main")).not.toContainText("Sample Person");
        await expect(page.locator("main ul")).toHaveCount(0);
      });
    }
  });
} else {
  test.describe("with the synthetic profile", () => {
    test("/ takes the name, bio and contact link from the profile", async ({ page }) => {
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sample Person");
      await expect(page.locator(".bio")).toHaveText(
        "A synthetic profile used only by tests and fixtures.",
      );
      await expect(page.getByRole("link", { name: "Contact" }).first()).toHaveAttribute(
        "href",
        "/contact",
      );
    });

    test("/about shows exactly the supplied facts", async ({ page }) => {
      const response = await page.goto("/about");
      expect(response?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sample Person");
      const main = page.getByRole("main");
      await expect(main).toContainText("A synthetic profile used only by tests and fixtures.");
      await expect(main.getByText("It has a second paragraph")).toBeVisible();
      await expect(main.getByRole("heading", { name: "Sample section" })).toBeVisible();
      const link = main.getByRole("link", { name: "Sample code host" });
      await expect(link).toHaveAttribute("href", "https://code.example.invalid/sample-person");
      await expect(link).toHaveAttribute("rel", "noopener noreferrer");
      expect(await main.innerText()).not.toMatch(PLACEHOLDER);
    });

    test("/contact lists the released contacts, then the profile handles", async ({ page }) => {
      const response = await page.goto("/contact");
      expect(response?.status()).toBe(200);
      const main = page.getByRole("main");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Contact");
      await expect(main.getByRole("link")).toHaveText([
        "Sample mail",
        "Sample code",
        "Sample code host",
        "Sample social",
      ]);
      await expect(main.getByRole("heading", { level: 2 })).toHaveText("Elsewhere");
      expect(await main.innerText()).not.toMatch(PLACEHOLDER);
    });

    test("the About link in the header reaches the page", async ({ page }) => {
      await page.goto("/");
      await page.getByRole("link", { name: "About", exact: true }).first().click();
      await expect(page).toHaveURL(/\/about$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sample Person");
    });

    for (const path of ["/about", "/contact"]) {
      test(`axe WCAG 2.2 AA on ${path}`, async ({ page }) => {
        await page.goto(path);
        const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
        expect(violations.map((violation) => violation.id)).toEqual([]);
      });
    }
  });
}
