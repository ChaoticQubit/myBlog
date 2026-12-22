import { connect } from "@myblog/db/client";
import { expect, type Locator, type Page, test } from "@playwright/test";

const PREFIX = "e2e-live";
const SEARCH_CATCH_UP = { timeout: 25_000 };
const [FIRST, SECOND, HELD] = [`${PREFIX} first`, `${PREFIX} second`, `${PREFIX} held back`];

async function owner(run: (sql: ReturnType<typeof connect>["sql"]) => Promise<unknown>) {
  const connection = connect("owner_admin");
  try {
    await run(connection.sql);
  } finally {
    await connection.close();
  }
}

const books = (...titles: string[]) =>
  owner(async (sql) => {
    for (const title of titles) {
      await sql`insert into media_entries (kind, title, private) values ('book', ${title}, false)`;
    }
  });

const clear = () => owner((sql) => sql`delete from media_entries where title like ${`${PREFIX}%`}`);

test.beforeAll(async () => {
  await clear();
  await owner(
    (sql) => sql`insert into profile (name, body)
      values ('Sample Person', '{"version": 1, "blocks": []}') on conflict (id) do nothing`,
  );
});

test.afterAll(clear);

/**
 * Adds a book the way the owner does: the shelf drawer, shown to visitors, which saves by itself.
 */
async function addOnShelf(page: Page, title: string): Promise<void> {
  await page.goto("/shelf");
  const before = await waitingNumber(page);
  await page.getByRole("button", { name: "Add to shelf" }).click();
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("switch", { name: "Show to visitors" }).click();
  await drawer.getByLabel("Title", { exact: true }).fill(title);
  await expect(drawer.getByRole("status")).toHaveText("Saved", { timeout: 10_000 });
  await drawer.getByRole("button", { name: "Done" }).click();
  await page.reload();
  await expect.poll(() => waitingNumber(page)).toBe(before + 1);
}

/**
 * Ships only this spec's entries, plus what a very first release cannot do without.
 */
async function keepOwnPicked(drawer: Locator, leftOut: string[] = []): Promise<void> {
  await expect(drawer.locator(".adm-boxed")).toBeVisible();
  const first = await drawer.getByText("This is the first time").isVisible();
  for (const row of await drawer.locator(".adm-boxed").locator("li").all()) {
    const text = await row.innerText();
    const mine = text.includes(PREFIX) && !text.includes("Removed") && !text.includes("private");
    const needed = first && /Profile|Site settings/.test(text);
    if ((mine || needed) && !leftOut.some((title) => text.includes(title))) continue;
    await row.getByRole("checkbox").uncheck();
  }
}

async function openDrawer(page: Page): Promise<Locator> {
  await page.locator('.adm-actions a[href="/live"]').click();
  const drawer = page.locator("dialog.adm-drawer[open]");
  await expect(drawer).toBeVisible();
  return drawer;
}

async function waitingNumber(page: Page): Promise<number> {
  const shown = page.locator('.adm-actions a[href="/live"] b');
  return (await shown.count()) === 0 ? 0 : Number(await shown.innerText());
}

test("reviews, leaves one out, makes the rest live and goes back", async ({ page }) => {
  test.setTimeout(3 * SEARCH_CATCH_UP.timeout + 30_000);
  await books(FIRST);
  await page.goto("/shelf");
  let drawer = await openDrawer(page);
  await keepOwnPicked(drawer);
  await drawer.getByRole("button", { name: "Make it live" }).click();
  await expect(drawer.getByText("live now.")).toBeVisible(SEARCH_CATCH_UP);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(page.locator('.adm-actions a[href="/live"]')).toBeFocused();

  await books(HELD);
  await addOnShelf(page, SECOND);
  const before = await waitingNumber(page);
  drawer = await openDrawer(page);
  await keepOwnPicked(drawer, [HELD]);
  await drawer.getByRole("button", { name: "Make it live" }).click();
  await expect(drawer.getByText("1 change is live now.")).toBeVisible(SEARCH_CATCH_UP);
  await expect(drawer.getByText("not connected yet")).toBeVisible();
  await expect.poll(() => waitingNumber(page)).toBe(before - 1);

  await drawer.getByRole("link", { name: "Put the old version back" }).click();
  await expect(page.getByRole("heading", { name: "Go back to an earlier version" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Leaves your public site" })).toBeVisible();
  await expect(page.getByRole("main").getByText(SECOND)).toBeVisible();
  const goBack = page.getByRole("button", { name: "Go back to this version" });
  await expect(goBack).toBeDisabled();
  await page.getByLabel("Yes, change my public site back").check();
  await goBack.click();
  await expect(page.getByRole("main").getByText("live now.")).toBeVisible(SEARCH_CATCH_UP);
  await expect.poll(() => waitingNumber(page)).toBe(before);
});
