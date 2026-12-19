import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./fixtures";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const PAGES = [
  { name: "home", path: "/" },
  { name: "essay", path: "/writing/where-does-an-agent-wake-up" },
];
const THEMES = ["dark", "light"] as const;

for (const { name, path } of PAGES) {
  for (const theme of THEMES) {
    test(`axe WCAG 2.2 AA on ${name} in ${theme}`, async ({ page }) => {
      await page.goto(path);
      const button = page.getByRole("button", { name: "Dark mode" });
      const dark = (await button.getAttribute("aria-pressed")) === "true";
      if ((theme === "dark") !== dark) await button.click();
      await expect
        .poll(() => page.evaluate(() => document.documentElement.dataset.theme))
        .toBe(theme);

      const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
      const summary = violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        nodes: violation.nodes.map((node) => node.target.join(" ")),
      }));
      expect(summary).toEqual([]);
    });
  }
}
