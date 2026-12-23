import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { connect } from "@myblog/db/client";
import { expect, type Page, test } from "@playwright/test";
import sharp from "sharp";

const PREFIX = "e2e-picker";
let script = "";
let styles = "";

test.use({ bypassCSP: true });

async function sql<T>(use: (q: ReturnType<typeof connect>["sql"]) => Promise<T>): Promise<T> {
  const owner = connect("owner_admin");
  try {
    return await use(owner.sql);
  } finally {
    await owner.close();
  }
}

const clear = () =>
  sql(async (q) => {
    await q`delete from media_assets where name like ${`${PREFIX}%`}`;
    await q`delete from blobs b where b.mime = 'image/webp'
      and not exists (select from media_variants v where v.blob_hash = b.hash)
      and not exists (select from snapshots s where b.hash = any (s.blobs))`;
  });

async function shapes(name: string, fill: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500">
    <rect width="100%" height="100%" fill="${fill}"/>
    <circle cx="260" cy="220" r="110" fill="#fff5"/></svg>`;
  const buffer = await sharp(Buffer.from(svg)).png().toBuffer();
  return { name: `${PREFIX} ${name}.png`, mimeType: "image/png", buffer };
}

test.beforeAll(() => {
  const out = join(mkdtempSync(join(tmpdir(), "picker-")), "harness.js");
  execFileSync("bun", [
    "build",
    resolve("e2e/picker-harness.tsx"),
    "--target=browser",
    "--format=iife",
    `--define=process.env.NODE_ENV="production"`,
    "--banner=globalThis.process??={env:{}};",
    `--outfile=${out}`,
  ]);
  script = readFileSync(out, "utf8");
  const sheet = resolve("../../packages/ui/styles/admin/images.css");
  styles = readFileSync(sheet, "utf8").replace(/^@import .*$/m, "");
});

const picked = async (page: Page) =>
  JSON.parse((await page.getByTestId("picked").textContent()) || "null");
const drawer = (page: Page) => page.getByRole("dialog");
const tile = (page: Page, name: string) =>
  drawer(page)
    .locator(".adm-images-grid button")
    .filter({ hasText: `${PREFIX} ${name}` });

async function openPicker(page: Page) {
  await page.goto("/shelf");
  await page.addStyleTag({ content: styles });
  await page.addScriptTag({ content: script });
  await page.getByRole("button", { name: "Open picker" }).click();
  await expect(drawer(page).getByRole("heading", { level: 1 })).toHaveText("Choose a picture");
}

async function axe(page: Page, state: string) {
  await page.waitForFunction(() => document.getAnimations().length === 0);
  const found = await new AxeBuilder({ page }).include("dialog").analyze();
  expect(found.violations.map((each) => `${state}: ${each.id} ${each.nodes[0]?.target}`)).toEqual(
    [],
  );
}

test.beforeEach(clear);
test.afterAll(clear);

test("adds a picture, asks for its description first and hands it back", async ({ page }) => {
  await openPicker(page);
  await drawer(page)
    .locator('input[type="file"]')
    .setInputFiles(await shapes("new", "#2f4b73"));
  await expect(tile(page, "new")).toContainText("No description");
  await tile(page, "new").click();
  await expect(drawer(page).getByRole("heading", { level: 1 })).toHaveText("Describe this picture");
  const description = drawer(page).getByRole("textbox", { name: /^Description/ });
  await expect(description).toBeFocused();
  await description.fill("A circle on blue");
  await drawer(page).getByRole("button", { name: "Use this picture" }).click();
  await expect(drawer(page)).toBeHidden();

  const [row] = await sql(
    (q) => q`select id::text as id, alt from media_assets where name = ${`${PREFIX} new`}`,
  );
  expect(row?.alt).toBe("A circle on blue");
  const chosen = await picked(page);
  expect(chosen).toMatchObject({
    id: row?.id,
    alt: "A circle on blue",
    caption: null,
    width: 800,
    height: 500,
  });
  expect(chosen.variants[0].src).toMatch(/^\/media\/[0-9a-f]{64}-688\.webp$/);

  await page.getByRole("button", { name: "Open picker" }).click();
  await tile(page, "new").click();
  await expect(drawer(page)).toBeHidden();
  expect((await picked(page)).alt).toBe("A circle on blue");
});

test("can use a picture left without a description, and Escape steps back", async ({ page }) => {
  await openPicker(page);
  await drawer(page)
    .locator('input[type="file"]')
    .setInputFiles(await shapes("plain", "#1f5f58"));
  await tile(page, "plain").focus();
  await page.keyboard.press("Enter");
  await expect(drawer(page).getByRole("heading", { level: 1 })).toHaveText("Describe this picture");
  await page.keyboard.press("Escape");
  await expect(drawer(page).getByRole("heading", { level: 1 })).toHaveText("Choose a picture");
  await tile(page, "plain").click();
  await drawer(page).getByRole("button", { name: "Use this picture" }).click();
  await expect(drawer(page)).toBeHidden();
  expect(await picked(page)).toMatchObject({ alt: "" });
  await page.getByRole("button", { name: "Open picker" }).click();
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toBeHidden();
});

test("is sound at both widths and themes", async ({ page }) => {
  for (const width of [1440, 390]) {
    for (const colorScheme of ["dark", "light"] as const) {
      await clear();
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await openPicker(page);
      await drawer(page)
        .locator('input[type="file"]')
        .setInputFiles(await shapes("wide", "#6f2b40"));
      await expect(tile(page, "wide")).toBeVisible();
      await axe(page, `picker ${width} ${colorScheme}`);
      await tile(page, "wide").click();
      await axe(page, `describing ${width} ${colorScheme}`);
    }
  }
});
