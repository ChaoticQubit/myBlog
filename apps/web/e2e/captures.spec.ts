import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures";

const OUT = join(process.cwd(), "test-results", "captures", "final");
const PAGES = [
  { name: "home", path: "/" },
  { name: "essay", path: "/writing/where-does-an-agent-wake-up" },
];
const THEMES = ["dark", "light"] as const;

for (const { name, path } of PAGES) {
  for (const theme of THEMES) {
    test(`capture ${name} ${theme}`, async ({ page, browserName, guard }, info) => {
      mkdirSync(OUT, { recursive: true });
      await page.goto(path);
      const button = page.getByRole("button", { name: "Dark mode" });
      const dark = (await button.getAttribute("aria-pressed")) === "true";
      if ((theme === "dark") !== dark) await button.click();
      await expect
        .poll(() => page.evaluate(() => document.documentElement.dataset.theme))
        .toBe(theme);
      await page.evaluate(() => document.fonts.ready);
      await guard.assertCleanThenStop();
      const width = info.project.use.viewport?.width;
      await page.screenshot({
        path: join(OUT, `${name}-${theme}-${width}-${browserName}.png`),
        fullPage: true,
        caret: "initial",
      });
    });
  }
}
