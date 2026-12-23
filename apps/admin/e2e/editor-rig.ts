import AxeBuilder from "@axe-core/playwright";
import { type EditorJson, fromEditor } from "@myblog/blocks/editor";
import { connect } from "@myblog/db/client";
import { expect, type Page, test } from "@playwright/test";
import sharp from "sharp";

const POLICY =
  "style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'";

const broken: string[] = [];

/** Gives a page the style policy the dashboard is about to have and notes every breach. */
export async function watch(page: Page): Promise<void> {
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
}

/** Every page of a test is watched, and any breach or error on it fails the test. */
export function underPolicy(): void {
  test.beforeEach(async ({ page }) => {
    broken.length = 0;
    await watch(page);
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

/** A command's `focus()` lands on the next frame, so a key pressed before it goes astray. */
const settled = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

async function reported(page: Page) {
  await settled(page);
  const before = await page.evaluate(() => window.reports ?? 0);
  await page.getByRole("textbox", { name: "Title", exact: true }).focus();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await page.keyboard.press("Backspace");
  await page.getByRole("textbox", { name: "Title", exact: true }).blur();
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

export async function sql<T>(use: (q: ReturnType<typeof connect>["sql"]) => Promise<T>) {
  const owner = connect("owner_admin");
  try {
    return await use(owner.sql);
  } finally {
    await owner.close();
  }
}

/** Removes the pictures whose name starts with `prefix`. */
export const clearPictures = (prefix: string) =>
  sql(async (q) => {
    await q`delete from media_assets where name like ${`${prefix}%`}`;
    await q`delete from blobs b where b.mime = 'image/webp'
      and not exists (select from media_variants v where v.blob_hash = b.hash)
      and not exists (select from snapshots s where b.hash = any (s.blobs))`;
  });

export async function picture(name: string, fill: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="500">
    <rect width="100%" height="100%" fill="${fill}"/>
    <circle cx="300" cy="220" r="120" fill="#fff5"/></svg>`;
  const buffer = await sharp(Buffer.from(svg)).png().toBuffer();
  return { name: `${name}.png`, mimeType: "image/png", buffer };
}
