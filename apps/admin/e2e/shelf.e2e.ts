import { rmSync, writeFileSync } from "node:fs";
import { connect } from "@myblog/db/client";
import { expect, test } from "@playwright/test";
import { TARGET_FILE } from "../playwright.config.ts";

const PREFIX = "e2e-shelf";
const ORIGIN = { Origin: "http://admin.localhost:4100" };

test.beforeEach(() => {
  writeFileSync(TARGET_FILE, "local\n");
});

test.afterAll(async () => {
  rmSync(TARGET_FILE, { force: true });
  const owner = connect("owner_admin");
  await owner.sql`delete from media_entries where title like ${`${PREFIX}%`}`;
  await owner.close();
});

test.describe("the shelf screen", () => {
  test("renders inside the frame with a form built from the displayed target", async ({ page }) => {
    const res = await page.goto("/shelf");
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Shelf", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add entry" })).toBeVisible();
    await expect(page.locator('form.shelf-add input[name="displayedTarget"]')).toHaveValue("local");
  });

  test("adds an entry hidden, shows it as text, then edits, orders and reveals it", async ({
    page,
  }) => {
    const title = `${PREFIX} <b>one</b>`;
    await page.goto("/shelf");
    const add = page.locator("form.shelf-add");
    await add.getByLabel("Kind").selectOption("film");
    await add.getByLabel("Title").fill(title);
    await add.getByLabel("Position").fill("7");
    await add.getByRole("button", { name: "Add entry" }).click();
    await expect(page.getByRole("status")).toContainText("Saved to the local database");

    const item = page.locator("li[data-entry]").filter({ hasText: PREFIX });
    await expect(item.getByRole("heading", { level: 2 })).toHaveText(title);
    await expect(item.locator("b")).toHaveCount(0);
    await expect(item.getByLabel("Hidden")).toBeChecked();

    await item.getByLabel("Position").fill("2");
    await item.getByLabel("Hidden").uncheck();
    await item.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("status")).toContainText("Saved to the local database");
    const again = page.locator("li[data-entry]").filter({ hasText: PREFIX });
    await expect(again.getByLabel("Hidden")).not.toBeChecked();
    await expect(again.getByLabel("Position")).toHaveValue("2");
  });

  test("an edit form older than the stored row is refused with 409 and echoes the edit", async ({
    browser,
  }) => {
    const owner = connect("owner_admin");
    await owner.sql`insert into media_entries (kind, title, private) values ('film', ${`${PREFIX} stale`}, true)`;
    await owner.close();
    const first = await browser.newPage();
    const second = await browser.newPage();
    await first.goto("/shelf");
    await second.goto("/shelf");
    const form = (page: typeof first) =>
      page.locator("li[data-entry]").filter({ hasText: `${PREFIX} stale` });
    await form(first).getByLabel("Position").fill("4");
    await form(first).getByRole("button", { name: "Save" }).click();
    await expect(first.getByRole("status")).toContainText("Saved to the local database");
    await form(second).getByLabel("Position").fill("9");
    await form(second).getByLabel("Title").fill(`${PREFIX} stale second edit`);
    const [response] = await Promise.all([
      second.waitForResponse((r) => r.url().endsWith("/shelf/save")),
      form(second).getByRole("button", { name: "Save" }).click(),
    ]);
    expect(response.status()).toBe(409);
    expect(await response.text()).toContain(`title: ${PREFIX} stale second edit`);
    await first.goto("/shelf");
    await expect(form(first).getByLabel("Position")).toHaveValue("4");
    await first.close();
    await second.close();
  });

  test("a link that is not https is refused and nothing is saved", async ({ page }) => {
    await page.goto("/shelf");
    const add = page.locator("form.shelf-add");
    await add.getByLabel("Title").fill(`${PREFIX} bad link`);
    await add.getByLabel("Link (https only)").evaluate((el) => {
      (el as HTMLInputElement).type = "text";
    });
    await add.getByLabel("Link (https only)").fill("javascript:alert(1)");
    await add.getByRole("button", { name: "Add entry" }).click();
    await expect(page.getByRole("status")).toContainText("Not saved");
    await expect(page.locator("li[data-entry]").filter({ hasText: "bad link" })).toHaveCount(0);
  });

  test("/shelf/save refuses a stale or missing displayed target and a foreign Origin", async ({
    request,
  }) => {
    const fields = { title: `${PREFIX} refused`, kind: "book", position: "0" };
    const stale = await request.post("/shelf/save", {
      headers: ORIGIN,
      form: { ...fields, displayedTarget: "prod" },
    });
    expect(stale.status()).toBe(409);
    const missing = await request.post("/shelf/save", { headers: ORIGIN, form: fields });
    expect(missing.status()).toBe(400);
    const foreign = await request.post("/shelf/save", {
      headers: { Origin: "http://evil.example" },
      form: { ...fields, displayedTarget: "local" },
    });
    expect(foreign.status()).toBe(403);
  });

  test("an essay snapshots the shown shelf by value", async ({ page }) => {
    const title = `${PREFIX} snapshot`;
    const owner = connect("owner_admin");
    await owner.sql`insert into media_entries (kind, title, private) values ('book', ${title}, false)`;
    await owner.close();
    await page.goto("/writing/new");
    await page.getByLabel("Title", { exact: true }).fill("Snapshot draft");
    await page.getByLabel("Slug").fill("snapshot-draft");
    await page.getByLabel("Summary").fill("A summary.");
    await page.getByLabel("Body (Markdown)").fill("Body.");
    await page.getByRole("button", { name: "Snapshot shelf" }).click();
    await expect(page).toHaveURL(/preview=1/);
    await expect(page.getByLabel(/Other front matter/)).toHaveValue(new RegExp(title));
    const edit = connect("owner_admin");
    await edit.sql`update media_entries set title = ${`${PREFIX} renamed`} where title = ${title}`;
    await edit.close();
    await page.reload();
    await expect(page.getByLabel(/Other front matter/)).toHaveValue(new RegExp(title));
  });
});
