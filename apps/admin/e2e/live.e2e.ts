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
  await expect(drawer.getByRole("status")).toHaveText("All edits saved", { timeout: 10_000 });
  await drawer.getByRole("button", { name: "Done" }).click();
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
    const needed = first && /About you|Site settings/.test(text);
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

/** Answers the count read with `changes` waiting, and says how often it was asked. */
async function countedAs(page: Page, answer: () => { token: string; changes: number }) {
  const asked = { times: 0 };
  await page.route("**/live/review", (route) => {
    asked.times += 1;
    const { token, changes } = answer();
    const review = { token, changes: Array.from({ length: changes }, () => ({})) };
    return route.fulfill({ json: { status: "ok", review } });
  });
  return asked;
}

test("counts a save while the drawer is open and typing goes on", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.goto("/shelf");
  const before = await waitingNumber(page);
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  await page.getByRole("button", { name: "Add to shelf" }).click();
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("switch", { name: "Show to visitors" }).click();
  const title = drawer.getByLabel("Title", { exact: true });
  await title.pressSequentially(`${PREFIX} typed`);
  const note = drawer.getByLabel("Note");
  await note.click();
  await note.pressSequentially("first half,");
  const scrolled = await drawer.evaluate((panel) => panel.scrollTop);
  expect(scrolled).toBeGreaterThan(0);
  await expect.poll(() => waitingNumber(page), { timeout: 10_000 }).toBe(before + 1);
  await expect(drawer).toBeVisible();
  await expect(note).toBeFocused();
  expect(await drawer.evaluate((panel) => panel.scrollTop)).toBe(scrolled);
  await note.pressSequentially(" second half", { delay: 120 });
  await expect(drawer.getByRole("status")).toHaveText("All edits saved", { timeout: 10_000 });
  await expect(note).toHaveValue("first half, second half");
  await expect(title).toHaveValue(`${PREFIX} typed`);
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
});

test("counts again after a switch, with few reads, and never shows a failed read as none", async ({
  page,
}) => {
  await page.goto("/settings");
  let answer = { token: "t", changes: 41 };
  const asked = await countedAs(page, () => answer);
  const rss = page.getByRole("switch", { name: "RSS feed" });
  await rss.click();
  await rss.click();
  await expect.poll(() => waitingNumber(page)).toBe(41);
  expect(asked.times).toBeLessThanOrEqual(2);

  answer = { token: "", changes: 0 };
  await rss.click();
  await expect(page.locator(".adm-actions .adm-uncounted")).toBeVisible();
  answer = { token: "t", changes: 7 };
  await rss.click();
  await expect.poll(() => waitingNumber(page)).toBe(7);
});

test("counts again after a sync", async ({ page }) => {
  await page.route("**/projects/save/sync", (route) =>
    route.fulfill({ json: { ok: true, message: "Synced.", cards: null } }),
  );
  await page.goto("/projects");
  await countedAs(page, () => ({ token: "t", changes: 23 }));
  const login = page.getByLabel("GitHub name");
  if (await login.isVisible()) await login.fill("sample-person");
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect.poll(() => waitingNumber(page)).toBe(23);
});
