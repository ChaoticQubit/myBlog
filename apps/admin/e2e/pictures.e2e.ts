import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { type Connection, connect } from "@myblog/db/client";
import { assetsOf, diff } from "@myblog/site/diff";
import { DEFAULT_FEATURES } from "@myblog/site/features";
import { readLive } from "@myblog/site/live";
import { release } from "@myblog/site/release";
import { DEFAULT_SITE_DESIGN, DEFAULT_SITE_IDENTITY, SITE_KEYS } from "@myblog/site/settings";
import { readWorking } from "@myblog/site/working";
import { expect, type Page, type Route, test } from "@playwright/test";
import sharp from "sharp";

const PREFIX = "e2e-pictures";
const UPLOAD = "**/pictures/upload";
const EMPTY = "No pictures yet. Press Add images, or drop files on this page.";

async function asOwner<T>(use: (owner: Connection) => Promise<T>): Promise<T> {
  const owner = connect("owner_admin");
  try {
    return await use(owner);
  } finally {
    await owner.close();
  }
}

/** Releases this spec's own changes, with what a very first release cannot do without. */
async function publishOwn(owner: Connection): Promise<void> {
  const { snapshots, problems } = await readWorking(owner);
  const live = await readLive(owner);
  const all = diff(snapshots, live, problems);
  const essays = all.filter((change) => change.title.startsWith(PREFIX));
  const used = new Set(
    essays
      .flatMap((change) => [change.before, change.after])
      .flatMap((item) => (item ? assetsOf(item) : []))
      .map((use) => use.assetId),
  );
  const own = [...essays, ...all.filter((each) => each.kind === "asset" && used.has(each.id))];
  if (own.length === 0) return;
  const first = all.filter(
    (change) => change.change === "new" && (change.kind === "site" || change.kind === "profile"),
  );
  expect(await release(owner, [...own, ...first], null)).toEqual(
    expect.objectContaining({ ok: true }),
  );
}

const clear = () =>
  asOwner(async (owner) => {
    const { sql } = owner;
    await sql`delete from articles where slug like ${`${PREFIX}%`}`;
    await sql`delete from media_assets where name like ${`${PREFIX}%`}`;
    await sql`delete from blobs b where b.mime = 'image/webp'
      and not exists (select from media_variants v where v.blob_hash = b.hash)
      and not exists (select from snapshots s where b.hash = any (s.blobs))`;
    await publishOwn(owner);
  });

async function prepareSite(): Promise<void> {
  await asOwner(async ({ sql }) => {
    await sql`insert into profile (name, body)
      values ('Sample Person', '{"version": 1, "blocks": []}') on conflict (id) do nothing`;
    for (const [key, value] of [
      [SITE_KEYS.identity, DEFAULT_SITE_IDENTITY],
      [SITE_KEYS.design, DEFAULT_SITE_DESIGN],
      [SITE_KEYS.features, DEFAULT_FEATURES],
    ] as const) {
      await sql`insert into settings (key, value, public)
        values (${key}, ${JSON.stringify(value)}::text::jsonb, true) on conflict (key) do nothing`;
    }
  });
}

const HUES = ["#2f4b73", "#1f5f58", "#a34a26", "#6f2b40", "#48602f", "#3d3a5c"];
let drawn = 0;

/** A picture made of plain shapes, never twice the same. */
async function shapes(name: string, width = 900, height = 600) {
  drawn += 1;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="${HUES[drawn % HUES.length]}"/>
    <circle cx="${(width / 10) * (2 + (drawn % 6))}" cy="${height / 2}" r="${height / 4}" fill="#fff5"/>
    <rect y="${height - 20 - drawn * 3}" width="100%" height="12" fill="#fff4"/></svg>`;
  const buffer = await sharp(Buffer.from(svg)).png().toBuffer();
  return { name: `${PREFIX} ${name}.png`, mimeType: "image/png", buffer };
}

const bad = { name: `${PREFIX} moving.gif`, mimeType: "image/gif", buffer: Buffer.from("GIF89a") };
const chooser = (page: Page) => page.locator('input[type="file"]').first();
const tile = (page: Page, name: string) =>
  page.locator(".adm-images-grid button").filter({ hasText: `${PREFIX} ${name}` });
const row = (page: Page, file: string) =>
  page.locator(".adm-images-uploads li").filter({ hasText: `${PREFIX} ${file}` });
const drawer = (page: Page) => page.getByRole("dialog");
const field = (page: Page, label: string) =>
  drawer(page).getByRole("textbox", { name: new RegExp(`^${label}`) });
const saved = (page: Page) =>
  expect(drawer(page).getByRole("status")).toHaveText("All edits saved", { timeout: 10_000 });

const stored = (name: string) =>
  asOwner(async ({ sql }) => {
    const rows = await sql<{ id: string; name: string; alt: string; caption: string | null }[]>`
      select id::text as id, name, alt, caption from media_assets
      where name = ${`${PREFIX} ${name}`}`;
    return rows;
  });

async function add(page: Page, ...names: string[]) {
  await chooser(page).setInputFiles(await Promise.all(names.map((name) => shapes(name))));
  for (const name of names) await expect(row(page, name)).toContainText("Added.");
}

async function open(page: Page, name: string) {
  await tile(page, name).click();
  await expect(drawer(page).getByRole("heading", { level: 1 })).toHaveText(`${PREFIX} ${name}`);
}

async function axe(page: Page, state: string) {
  await page.waitForFunction(() => document.getAnimations().length === 0);
  const found = await new AxeBuilder({ page }).analyze();
  expect(found.violations.map((each) => `${state}: ${each.id} ${each.nodes[0]?.target}`)).toEqual(
    [],
  );
}

test.beforeEach(async ({ page }) => {
  await clear();
  await page.goto("/images");
});

test.afterAll(clear);

test("the list of pictures needs the access key", async ({ playwright, baseURL }) => {
  const stranger = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
  });
  expect((await stranger.get("/pictures/list")).status()).toBe(403);
  await stranger.dispose();
});

test("an empty library says what to do and takes one picture", async ({ page }) => {
  const others = await asOwner(async ({ sql }) => sql`select 1 from media_assets limit 1`);
  test.skip(others.length > 0, "the library holds pictures this spec did not add");
  await expect(page.getByText(EMPTY)).toBeVisible();
  await expect(page.getByText("No pictures yet", { exact: true })).toBeVisible();
  await expect(page.getByText("JPEG, PNG, WebP or AVIF, up to 25 MB each.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Images" })).toHaveAttribute("aria-current", "page");

  await add(page, "one");
  await expect(tile(page, "one")).toContainText("No description");
  await expect(tile(page, "one")).toContainText("Not used");
  await expect(page.getByText("1 picture, with no description")).toBeVisible();
  await expect.poll(async () => (await stored("one")).length).toBe(1);
  const image = tile(page, "one").locator("img");
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(688);
});

test("adds several with a refused one between them, newest first", async ({ page }) => {
  await chooser(page).setInputFiles([await shapes("first"), bad, await shapes("last")]);
  await expect(row(page, "last")).toContainText("Added.");
  await expect(row(page, "first")).toContainText("Added.");
  await expect(row(page, "moving")).toContainText("GIF files are not taken");
  const names = await page.locator(".adm-images-grid strong").allTextContents();
  expect(names.filter((name) => name.startsWith(PREFIX))).toEqual([
    `${PREFIX} last`,
    `${PREFIX} first`,
  ]);
  await page.getByRole("button", { name: "Clear list" }).click();
  await expect(page.locator(".adm-images-uploads")).toHaveCount(0);
});

test("takes files dropped on the page and shows where they will land", async ({ page }) => {
  const { name, buffer } = await shapes("dropped");
  const carried = await page.evaluateHandle(
    ({ name, base64 }) => {
      const bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], name, { type: "image/png" }));
      return transfer;
    },
    { name, base64: buffer.toString("base64") },
  );
  await page.dispatchEvent("body", "dragenter", { dataTransfer: carried });
  await expect(page.getByText("Drop to add")).toBeVisible();
  await page.dispatchEvent("body", "dragover", { dataTransfer: carried });
  await page.dispatchEvent("body", "drop", { dataTransfer: carried });
  await expect(page.getByText("Drop to add")).toHaveCount(0);
  await expect(row(page, "dropped")).toContainText("Added.");
  await expect(tile(page, "dropped")).toBeVisible();
});

test("says a picture is already there and shows it", async ({ page }) => {
  const same = await shapes("twice");
  await chooser(page).setInputFiles(same);
  await expect(row(page, "twice")).toContainText("Added.");
  await page.getByRole("button", { name: "Clear list" }).click();
  await chooser(page).setInputFiles(same);
  await expect(row(page, "twice")).toContainText("already in the library");
  expect(await stored("twice")).toHaveLength(1);
  await row(page, "twice").getByRole("button", { name: "Show it" }).click();
  await expect(drawer(page).getByRole("heading", { level: 1 })).toHaveText(`${PREFIX} twice`);
});

test("cancels files, and warns before the page is left while one is going", async ({ page }) => {
  const held: Route[] = [];
  await page.route(UPLOAD, (route) => {
    held.push(route);
  });
  await chooser(page).setInputFiles([await shapes("going"), await shapes("queued")]);
  await expect.poll(() => held.length).toBe(1);

  const asked: string[] = [];
  page.once("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  await page.getByRole("link", { name: "Shelf" }).click();
  await expect(page).toHaveURL(/\/images$/);
  expect(asked).toEqual(["Pictures are still being added. Leave this page anyway?"]);

  await page.getByRole("button", { name: `Cancel ${PREFIX} queued.png` }).click();
  await expect(row(page, "queued")).toContainText("Cancelled.");
  await page.getByRole("button", { name: `Cancel ${PREFIX} going.png` }).click();
  await expect(row(page, "going")).toContainText("Cancelled.");
  await expect(page.getByRole("button", { name: "Clear list" })).toBeVisible();
  expect(held).toHaveLength(1);
  expect(await stored("going")).toEqual([]);
  expect(await stored("queued")).toEqual([]);
});

test("says when the connection is lost and goes on to the next file", async ({ page }) => {
  let first = true;
  await page.route(UPLOAD, (route) => {
    if (!first) return route.continue();
    first = false;
    return route.abort("connectionfailed");
  });
  await chooser(page).setInputFiles([await shapes("lost"), await shapes("after")]);
  await expect(row(page, "lost")).toContainText("The connection was lost.");
  await expect(row(page, "after")).toContainText("Added.");
});

test("a file over the size limit is refused in the dashboard's words", async ({ page }) => {
  const buffer = Buffer.alloc(27 * 1024 * 1024);
  await chooser(page).setInputFiles({ name: `${PREFIX} huge.png`, mimeType: "image/png", buffer });
  await expect(row(page, "huge")).toContainText("This file is over 25 MB.", { timeout: 30_000 });
});

test("name, description and caption save by themselves", async ({ page }) => {
  await add(page, "edit");
  await open(page, "edit");
  await expect(drawer(page).getByText("900 × 600 pixels")).toBeVisible();
  await expect(drawer(page).getByText("Nowhere yet.")).toBeVisible();
  await field(page, "Description").fill("A circle on a plain ground");
  await field(page, "Caption").fill("Shapes");
  await saved(page);
  await drawer(page).getByRole("button", { name: "Done" }).click();
  await expect(drawer(page)).toBeHidden();
  await expect(tile(page, "edit")).not.toContainText("No description");
  expect(await stored("edit")).toMatchObject([
    { alt: "A circle on a plain ground", caption: "Shapes" },
  ]);

  await open(page, "edit");
  await field(page, "Name").fill(`${PREFIX} renamed`);
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toBeHidden();
  await expect(tile(page, "renamed")).toBeVisible();
  await page.reload();
  await open(page, "renamed");
  await expect(field(page, "Description")).toHaveValue("A circle on a plain ground");
});

test("a change made somewhere else is a conflict the owner settles", async ({ page }) => {
  await add(page, "clash");
  await open(page, "clash");
  await asOwner(async ({ sql }) => {
    await sql`update media_assets set alt = 'Theirs' where name = ${`${PREFIX} clash`}`;
  });
  await field(page, "Description").fill("Mine");
  await expect(drawer(page).getByText("This was changed somewhere else")).toBeVisible({
    timeout: 10_000,
  });
  await drawer(page).getByRole("button", { name: "Overwrite with mine" }).click();
  await saved(page);
  expect(await stored("clash")).toMatchObject([{ alt: "Mine" }]);

  await drawer(page).getByRole("button", { name: "Remove" }).click();
  await drawer(page).getByRole("button", { name: "Yes, remove it" }).click();
  await expect(drawer(page)).toBeHidden();
  expect(await stored("clash")).toEqual([]);
});

async function essay(blocks: object[]): Promise<void> {
  await asOwner(async ({ sql }) => {
    const body = JSON.stringify({ version: 1, blocks });
    await sql`insert into articles (slug, title, summary, state, published_on, body)
      values (${`${PREFIX}-essay`}, ${`${PREFIX} essay`}, 'A sample essay.', 'ready',
        '2026-01-01', ${body}::text::jsonb)
      on conflict (slug) do update set body = excluded.body`;
  });
}

const image = (assetId: string) => ({
  id: randomUUID(),
  type: "image",
  assetId,
  alt: "Sample",
  size: "text",
});
const words = () => ({
  id: randomUUID(),
  type: "paragraph",
  text: [{ type: "text", text: "Sample words." }],
});

test("removes what is unused, keeps what is used, and says what the site still shows", async ({
  page,
}) => {
  await prepareSite();
  await add(page, "used", "spare");
  const used = (await stored("used"))[0]?.id as string;
  await essay([image(used)]);
  await page.reload();

  await open(page, "used");
  await expect(drawer(page).getByText(`Essay “${PREFIX} essay”, in the text`)).toBeVisible();
  await drawer(page).getByRole("button", { name: "Remove" }).click();
  await expect(drawer(page).getByRole("alert")).toContainText("Still used, so it is not removed.");
  await expect(drawer(page).getByRole("button", { name: "Yes, remove it" })).toHaveCount(0);
  await drawer(page).getByRole("button", { name: "Keep it" }).click();
  await drawer(page).getByRole("button", { name: "Done" }).click();

  await open(page, "spare");
  await drawer(page).getByRole("button", { name: "Remove" }).click();
  await expect(drawer(page).getByText("The site does not show it.")).toBeVisible();
  await drawer(page).getByRole("button", { name: "Yes, remove it" }).click();
  await expect(drawer(page)).toBeHidden();
  await expect(tile(page, "spare")).toHaveCount(0);
  await expect(page.locator(".adm-images-said")).toHaveText("Removed.");
  await expect(page.getByRole("button", { name: "Add images" }).first()).toBeFocused();

  await asOwner(publishOwn);
  await essay([words()]);
  await page.reload();
  await expect(tile(page, "used")).toContainText("Live");
  await expect(tile(page, "used")).toContainText("Not used");
  await open(page, "used");
  await drawer(page).getByRole("button", { name: "Remove" }).click();
  await expect(drawer(page).getByText("Only the live site shows it now.")).toBeVisible();
  await drawer(page).getByRole("button", { name: "Yes, remove it" }).click();
  await expect(page.locator(".adm-images-said")).toContainText(
    "it leaves the site at the next Make it live",
  );

  await page.locator('.adm-actions a[href="/live"]').click();
  const review = page.locator("dialog.adm-drawer[open]");
  await expect(review.locator(".adm-boxed")).toBeVisible();
  for (const item of await review.locator(".adm-boxed li").all()) {
    const text = await item.innerText();
    if (text.includes(`Image ${used.slice(0, 8)}`) && text.includes("Removed")) continue;
    await item.getByRole("checkbox").uncheck();
  }
  const liveBefore = await asOwner(async ({ sql }) => sql`select hash from live_items`);
  await review.getByRole("button", { name: "Make it live" }).click();
  await expect(review.getByText("Nothing went live.")).toBeVisible();
  await expect(review.getByText(`${PREFIX} essay`).first()).toBeVisible();
  await expect(
    review.getByText("It uses an image which would not be on the site. Tick the changes to both"),
  ).toBeVisible();
  expect(await asOwner(async ({ sql }) => sql`select hash from live_items`)).toEqual(liveBefore);
});

test("filters by description and use", async ({ page }) => {
  await add(page, "plain", "described");
  await open(page, "described");
  await field(page, "Description").fill("A described one");
  await saved(page);
  await drawer(page).getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "No description", exact: true }).click();
  await expect(tile(page, "plain")).toBeVisible();
  await expect(tile(page, "described")).toHaveCount(0);
  await page.getByRole("button", { name: "Not used", exact: true }).click();
  await expect(tile(page, "plain")).toBeVisible();
  await expect(tile(page, "described")).toBeVisible();
});

test("every step works from the keyboard and is announced", async ({ page }) => {
  const choosing = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add images" }).first().focus();
  await page.keyboard.press("Enter");
  await (await choosing).setFiles(await shapes("keys"));
  await expect(page.getByRole("status").filter({ hasText: "keys.png: Added." })).toBeAttached();

  await tile(page, "keys").focus();
  await page.keyboard.press("Enter");
  await expect(drawer(page)).toBeVisible();
  await field(page, "Description").focus();
  await page.keyboard.type("Typed by keyboard");
  await saved(page);
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toBeHidden();
  await expect(tile(page, "keys")).toBeFocused();

  await tile(page, "keys").focus();
  await page.keyboard.press("Enter");
  await drawer(page).getByRole("button", { name: "Remove" }).focus();
  await page.keyboard.press("Enter");
  await expect(drawer(page).getByRole("button", { name: "Keep it" })).toBeFocused();
  await drawer(page).getByRole("button", { name: "Yes, remove it" }).focus();
  await page.keyboard.press("Enter");
  await expect(tile(page, "keys")).toHaveCount(0);
});

test("is sound at both widths and themes", async ({ page }) => {
  for (const width of [1440, 390]) {
    for (const colorScheme of ["dark", "light"] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await clear();
      await page.goto("/images");
      await axe(page, `empty ${width} ${colorScheme}`);
      await chooser(page).setInputFiles([await shapes("wide"), bad]);
      await expect(row(page, "moving")).toContainText("GIF files");
      await axe(page, `list ${width} ${colorScheme}`);
      await open(page, "wide");
      await axe(page, `drawer ${width} ${colorScheme}`);
      await drawer(page).getByRole("button", { name: "Remove" }).click();
      await axe(page, `asking ${width} ${colorScheme}`);
      const sideways = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(sideways).toBeLessThanOrEqual(0);
    }
  }
});
