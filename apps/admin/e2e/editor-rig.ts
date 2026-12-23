import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { type EditorJson, fromEditor } from "@myblog/blocks/editor";
import { connect } from "@myblog/db/client";
import { expect, type Page, test } from "@playwright/test";
import sharp from "sharp";
import { SAMPLES } from "./editor-samples.ts";

type Sent = { title: string; content: EditorJson };

const SEEDED = "e2e-editor-";
const sent: Sent[] = [];

const broken: string[] = [];

/** Notes every breach of the dashboard's own policy and every thrown error on a page. */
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
}

/** Every page of a test is watched, and any breach or error on it fails the test. */
export function underPolicy(): void {
  test.beforeEach(async ({ page }) => {
    broken.length = 0;
    await watch(page);
  });
  test.afterEach(async () => {
    await sql((q) => q`delete from articles where slug like ${`${SEEDED}%`}`);
    expect(broken).toEqual([]);
  });
}

export const text = (page: Page) => page.getByRole("textbox", { name: "Essay" });
export const tool = (page: Page, name: string) =>
  page.getByRole("toolbar").getByRole("button", { name, exact: true });
export const dock = (page: Page) =>
  page.getByRole("region", { name: "Settings for what is selected" });
export const menu = (page: Page) => page.getByRole("listbox", { name: "Things to add" });

/** Stores a new essay that holds one of the sample texts, and answers its id. */
async function seed(sample: string): Promise<string> {
  const make = SAMPLES[sample];
  if (!make) throw new Error(`no sample called ${sample}`);
  const { doc, notes } = make();
  return sql(async (q) => {
    const [made] = await q<{ id: string }[]>`
      insert into articles (slug, title, body)
      values (${`${SEEDED}${randomUUID()}`}, 'A test essay',
        ${JSON.stringify(doc)}::text::jsonb)
      returning id::text as id`;
    if (!made) throw new Error("the essay was not stored");
    for (const [key, content] of notes) {
      await q`insert into article_notes (article_id, key, kind, text)
        values (${made.id}, ${key}, 'text', ${JSON.stringify(content)}::text::jsonb)`;
    }
    return made.id;
  });
}

/** Opens a sample on the page essays are written on, and keeps what that page sends to save. */
export async function open(page: Page, sample = "mock") {
  const id = await seed(sample);
  sent.length = 0;
  page.on("request", (request) => {
    if (request.method() !== "POST" || !request.url().endsWith("/writing/save")) return;
    sent.push((request.postDataJSON() as { value: Sent }).value);
  });
  const answer = await page.goto(`/writing/${id}`);
  expect(answer?.status()).toBe(200);
  expect(answer?.headers()["content-security-policy"]).toContain("default-src 'none'");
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

let marks = 0;

/** What the page sends to save once everything typed so far has reached it. */
export async function reported(page: Page): Promise<Sent> {
  await settled(page);
  marks += 1;
  const mark = `~${marks}`;
  const title = page.getByRole("textbox", { name: "Title", exact: true });
  await title.focus();
  await page.keyboard.press("End");
  await page.keyboard.type(mark);
  await title.blur();
  const marked = () => sent.findLast((each) => each.title.endsWith(mark));
  await expect.poll(() => marked() !== undefined, { timeout: 30_000 }).toBe(true);
  const found = marked() as Sent;
  await title.focus();
  await page.keyboard.press("End");
  for (let at = 0; at < mark.length; at += 1) await page.keyboard.press("Backspace");
  await title.blur();
  await expect(page.locator(".adm-save-words")).not.toHaveAttribute("data-state", /unsaved|saving/);
  return { title: found.title.slice(0, -mark.length), content: found.content };
}

/** The document the server reads from what the editor reports, which it must accept. */
export async function saved(page: Page) {
  const { content: json } = await reported(page);
  const result = fromEditor(json);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return { blocks: result.doc.blocks, notes: result.notes, json };
}

/** The sentences the server refuses the document with. */
export async function refused(page: Page) {
  const result = fromEditor((await reported(page)).content);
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
