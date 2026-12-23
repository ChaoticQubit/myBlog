import { expect, test } from "@playwright/test";
import { open, saved, text, tool, underPolicy, end } from "./editor-rig.ts";

underPolicy();

test("types into the sample essay and the server accepts it", async ({ page }) => {
  await open(page);
  await end(page);
  await page.keyboard.type(" Typed words.");
  await expect(text(page)).toContainText("Typed words.");
  const { blocks } = await saved(page);
  expect(JSON.stringify(blocks)).toContain("Typed words.");
});

test("shows what is on at the cursor", async ({ page }) => {
  await open(page);
  await text(page).getByText("bold").click();
  await expect(tool(page, "Bold")).toHaveAttribute("aria-pressed", "true");
});
