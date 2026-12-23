import AxeBuilder from "@axe-core/playwright";
import { type EditorJson, fromEditor } from "@myblog/blocks/editor";
import { expect, type Page, test } from "@playwright/test";

const POLICY =
  "style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'";

const broken: string[] = [];

/**
 * Every page of a test gets the style policy the dashboard is about to have, and any
 * breach of it, or any error on the page, fails the test.
 */
export function underPolicy(): void {
  test.beforeEach(async ({ page }) => {
    broken.length = 0;
    await page.exposeFunction("breach", (what: string) => broken.push(what));
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (event) => {
        (window as unknown as { breach: (what: string) => void }).breach(
          `${event.violatedDirective} ${event.blockedURI}`,
        );
      });
    });
    page.on("pageerror", (error) => broken.push(error.message));
    await page.route("**/editor-sample**", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: { ...response.headers(), "content-security-policy": POLICY },
      });
    });
  });
  test.afterEach(() => expect(broken).toEqual([]));
}

export const text = (page: Page) => page.getByRole("textbox", { name: "Essay" });
export const tool = (page: Page, name: string) =>
  page.getByRole("toolbar").getByRole("button", { name, exact: true });
export const dock = (page: Page) =>
  page.getByRole("region", { name: "Settings for what is selected" });
export const menu = (page: Page) => page.getByRole("listbox", { name: "Things to add" });

export async function open(page: Page, sample = "mock") {
  const answer = await page.goto(`/editor-sample?sample=${sample}`);
  expect(answer?.status()).toBe(200);
  expect(answer?.headers()["content-security-policy"]).toContain("style-src 'self'");
  await expect(text(page)).toBeVisible();
}

/** Puts the cursor at the very end of the text. */
export async function end(page: Page) {
  await text(page).focus();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
}

/** Starts an empty line after the last one. */
export async function freshLine(page: Page) {
  await end(page);
  await page.keyboard.press("Enter");
}

async function reported(page: Page) {
  const before = await page.evaluate(() => window.reports ?? 0);
  await page.getByRole("textbox", { name: "Title" }).focus();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await page.keyboard.press("Backspace");
  await page.getByRole("textbox", { name: "Title" }).blur();
  await expect.poll(() => page.evaluate(() => window.reports ?? 0)).toBeGreaterThan(before);
  return page.evaluate(() => window.essay?.content);
}

/** The document the server reads from what the editor reports, which it must accept. */
export async function saved(page: Page) {
  const result = fromEditor(await reported(page));
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  const json = (await page.evaluate(() => window.essay?.content)) as EditorJson;
  return { blocks: result.doc.blocks, notes: result.notes, json };
}

/** The sentences the server refuses the document with. */
export async function refused(page: Page) {
  const result = fromEditor(await reported(page));
  return result.ok ? [] : result.problems.map((problem) => problem.reason);
}

/** Copies with the real keyboard, then pastes into wherever the cursor is left. */
export async function copied(page: Page, data: Record<string, string>) {
  await page.evaluate((entries) => {
    const onCopy = (event: ClipboardEvent) => {
      for (const [type, value] of Object.entries(entries))
        event.clipboardData?.setData(type, value);
      event.preventDefault();
    };
    document.addEventListener("copy", onCopy, { capture: true, once: true });
  }, data);
  await page.keyboard.press("ControlOrMeta+c");
}

export async function paste(page: Page, data: Record<string, string>) {
  await copied(page, data);
  await page.keyboard.press("ControlOrMeta+v");
}

export async function axe(page: Page, state: string) {
  await page.waitForFunction(() => document.getAnimations().length === 0);
  const found = await new AxeBuilder({ page }).analyze();
  expect(found.violations.map((each) => `${state}: ${each.id} ${each.nodes[0]?.target}`)).toEqual(
    [],
  );
}
