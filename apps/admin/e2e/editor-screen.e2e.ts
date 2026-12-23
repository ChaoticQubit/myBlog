import { expect, type Page, test } from "@playwright/test";
import { axe, dock, menu, open, saved, text, tool, underPolicy, watch } from "./editor-rig.ts";

underPolicy();

const PRESSES = 60;

/** Milliseconds from each key press to the frame that shows it: the middle and the worst. */
async function typing(page: Page) {
  await page.evaluate(() => {
    const times: number[] = [];
    (window as unknown as { times: number[] }).times = times;
    document.addEventListener(
      "keydown",
      () => {
        const pressed = performance.now();
        requestAnimationFrame(() => setTimeout(() => times.push(performance.now() - pressed)));
      },
      { capture: true },
    );
  });
  for (let at = 0; at < PRESSES; at += 1) {
    await page.keyboard.press("a");
    await page.waitForTimeout(40);
  }
  const times = await page.evaluate(() => (window as unknown as { times: number[] }).times);
  const sorted = times.slice(-PRESSES).sort((a, b) => a - b);
  const at = (share: number) => Math.round(sorted[Math.floor(share * (sorted.length - 1))] ?? 0);
  return { middle: at(0.5), slow: at(0.95), worst: at(1) };
}

for (const sample of ["normal", "large"]) {
  test(`a ${sample} essay stays usable`, async ({ page, browserName }) => {
    test.setTimeout(120_000);
    await open(page, sample);
    const size = await text(page).evaluate((element) => element.textContent?.length ?? 0);
    await text(page).locator("p").nth(2).click();
    await page.keyboard.press("End");
    const measured = await typing(page);
    console.log(`TIMING ${browserName} ${sample} ${size} characters`, JSON.stringify(measured));
    expect(measured.middle).toBeLessThan(250);
    const { blocks } = await saved(page);
    expect(JSON.stringify(blocks)).toContain("a".repeat(PRESSES));
  });
}

test("a sample that does not exist answers 404", async ({ page }) => {
  const answer = await page.goto("/editor-sample?sample=nope");
  expect(answer?.status()).toBe(404);
});

const noSideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

for (const scheme of ["dark", "light"] as const) {
  test(`at 390 wide with touch, ${scheme}, reduced motion`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      colorScheme: scheme,
      reducedMotion: "reduce",
      storageState: test.info().project.use.storageState,
      baseURL,
    });
    const page = await context.newPage();
    await watch(page);
    await open(page, "full");
    expect(await noSideways(page)).toBeLessThanOrEqual(0);
    await axe(page, `${scheme} narrow`);

    for (const name of ["Bold", "Italic", "Heading", "Quote", "Code", "Add"]) {
      const box = await tool(page, name).boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
    }
    await text(page).getByText("The end.").tap();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await tool(page, "Add").tap();
    await expect(menu(page)).toBeInViewport();
    expect(await noSideways(page)).toBeLessThanOrEqual(0);
    await axe(page, `${scheme} narrow add menu`);
    await menu(page).getByRole("option", { name: "Tip box" }).tap();
    await page.keyboard.type("Tapped.");

    await text(page).getByText("Pears").tap();
    await expect(dock(page)).toBeInViewport();
    expect(await noSideways(page)).toBeLessThanOrEqual(0);
    await axe(page, `${scheme} narrow table`);
    await dock(page).getByRole("button", { name: "Row below" }).tap();

    await text(page).locator("sup").tap();
    await expect(page.getByRole("textbox", { name: "Side note text" })).toBeVisible();
    await axe(page, `${scheme} narrow note`);
    await dock(page).getByRole("button", { name: "Done" }).tap();

    expect(JSON.stringify((await saved(page)).blocks)).toContain("Tapped.");
    await context.close();
  });
}

test("a long title wraps and every line of it shows", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const title = page.getByRole("textbox", { name: "Title", exact: true });
  await title.fill("A rather long title that cannot possibly sit on one line of a phone");
  const hidden = await title.evaluate((box) => box.scrollHeight - box.clientHeight);
  expect(hidden).toBeLessThanOrEqual(1);
  await axe(page, "long title");
  await saved(page);
});
