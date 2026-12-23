import { createServer, type Server } from "node:http";
import AxeBuilder from "@axe-core/playwright";
import { type Connection, connect } from "@myblog/db/client";
import { expect, type Page, test } from "@playwright/test";
import { GITHUB_PORT, HOOK_PORT, LOCAL_DB_URL } from "../playwright.config.ts";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const PREFIX = "e2e-screen";
const OWNER = "e2e-screen-owner";
const OWNER_ID = 990077;
const DEBOUNCE_SETTLED_MS = 1200;

const own = (name: string) => `${PREFIX}-${name}`;
const TRAIL = own("trail-map");
const QUEUE = own("tiny-queue");
const MARGIN = own("margin");
const DOTFILES = own("dotfiles");
const SECRET = own("secret-notes");

let connection: Connection;
let github: Server;
let hook: Server;
let hookCalls = 0;
let listed: object[] = [];
let status = 200;
let held: Promise<void> = Promise.resolve();
let batchFloor = "0";
let others: { id: string; position: number }[] = [];
let serial = 0;

test.describe.configure({ mode: "serial", timeout: 180_000 });

const listen = (server: Server, port: number) =>
  new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
const closed = (server: Server) => new Promise((done) => server.close(done));

async function removeOwnRows(): Promise<void> {
  const { sql } = connection;
  await sql`delete from projects where slug like ${`${PREFIX}%`}`;
  await sql`delete from repositories where owner = ${OWNER}`;
  await sql`delete from sync_batches where id > ${batchFloor}
    and not exists (select 1 from repositories where sync_batch_id = sync_batches.id)`;
}

async function foreignProjects(): Promise<number> {
  const [row] = await connection.sql<{ n: number }[]>`
    select count(*)::int as n from projects where slug not like ${`${PREFIX}%`}`;
  return row?.n ?? 0;
}

test.beforeAll(async () => {
  connection = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: LOCAL_DB_URL });
  const { sql } = connection;
  const [batch] = await sql<{ id: string }[]>`
    select coalesce(max(id), 0)::text as id from sync_batches`;
  batchFloor = batch?.id ?? "0";
  await removeOwnRows();
  others = await sql<{ id: string; position: number }[]>`
    select id::text as id, position from projects`;
  github = createServer(async (_request, response) => {
    await held;
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(listed));
  });
  hook = createServer((_request, response) => {
    hookCalls += 1;
    response.end("{}");
  });
  await listen(github, GITHUB_PORT);
  await listen(hook, HOOK_PORT);
});

test.beforeEach(() => {
  hookCalls = 0;
  listed = [];
  status = 200;
  held = Promise.resolve();
});

test.afterEach(removeOwnRows);

test.afterAll(async () => {
  await closed(github);
  await closed(hook);
  for (const { id, position } of others) {
    await connection.sql`update projects set position = ${position}
      where id = ${id} and position <> ${position}`;
  }
  await connection.close();
});

async function add(
  name: string,
  note: string,
  language: string,
  { hidden = false, visibility = "public" } = {},
): Promise<void> {
  const { sql } = connection;
  serial += 1;
  const [repository] = await sql<{ id: string }[]>`
    insert into repositories (github_id, owner, owner_id, name, full_name, html_url, description,
      language, observed_visibility)
    values (${Date.now() * 100 + serial}, ${OWNER}, ${OWNER_ID}, ${name}, ${`${OWNER}/${name}`},
      ${`https://github.com/${OWNER}/${name}`}, ${note}, ${language}, ${visibility})
    returning id::text as id`;
  await sql`insert into projects (slug, repository_id, position, hidden)
    select ${name}, ${repository?.id ?? ""}, coalesce(max(position), 0) + 1, ${hidden}
    from projects`;
}

async function seed(): Promise<void> {
  await add(TRAIL, "Offline hiking maps in the browser.", "TypeScript");
  await add(QUEUE, "A job queue in one file.", "Go");
  await add(MARGIN, "Side notes for long pages.", "CSS");
  await add(DOTFILES, "My machine setup.", "Shell", { hidden: true });
  const { sql } = connection;
  const [batch] = await sql<{ id: string }[]>`
    insert into sync_batches (status, finished_at, repository_count)
    values ('complete', now(), 4) returning id::text as id`;
  await sql`update repositories set sync_batch_id = ${batch?.id ?? ""} where owner = ${OWNER}`;
}

async function stored(): Promise<string[]> {
  const rows = await connection.sql<{ slug: string }[]>`
    select slug from projects where slug like ${`${PREFIX}%`} order by position, id`;
  return rows.map((row) => row.slug);
}

const card = (page: Page, name: string) => page.getByRole("article", { name, exact: true });
const names = async (page: Page) =>
  (await page.locator(".adm-project h2").allTextContents()).filter((name) =>
    name.startsWith(PREFIX),
  );

async function open(page: Page): Promise<void> {
  await page.goto("/projects");
  await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled();
}

const words = (page: Page) => page.locator(".adm-save-words");
const barHeard = (page: Page) => page.locator(".adm-save [role=status]");
const SAVED = /^(All edits saved|Everything is live)$/;
const waitingShown = async (page: Page) => {
  const number = page.locator('.adm-actions a[href="/live"] b');
  return (await number.count()) === 0 ? 0 : Number(await number.innerText());
};

async function sound(page: Page, label: string): Promise<void> {
  const found = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(
    found.violations.map(
      (violation) => `${label} ${violation.id} ${violation.nodes.map((node) => node.target)}`,
    ),
  ).toEqual([]);
  const over = await page.evaluate(() => {
    const dialog = document.querySelector("dialog[open]");
    return Math.max(
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
      dialog ? dialog.scrollWidth - dialog.clientWidth : 0,
    );
  });
  expect(over, `${label} sideways overflow`).toBeLessThanOrEqual(0);
}

async function everywhere(page: Page, label: string): Promise<void> {
  for (const width of [1440, 768, 390]) {
    for (const colorScheme of ["dark", "light"] as const) {
      await page.setViewportSize({ width, height: width < 800 ? 844 : 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(300);
      await page.waitForFunction(() => document.getAnimations().length === 0);
      await sound(page, `${label} ${width} ${colorScheme}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "dark" });
}

test("the page renders inside the frame and is sound at every width and theme", async ({
  page,
}) => {
  await seed();
  const response = await page.goto("/projects");
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled();
  await expect(
    page.getByRole("navigation", { name: "Admin sections" }).locator('[aria-current="page"]'),
  ).toContainText("Projects");
  await everywhere(page, "main");
});

test("another site cannot post a change or a sync", async ({ request }) => {
  await seed();
  const [row] = await connection.sql<{ id: string }[]>`
    select id::text as id from projects where slug = ${TRAIL}`;
  const data = {
    save: "0f5b1f0e-5f5b-4a53-9b6e-1d1a6a1d7c11",
    version: null,
    value: { id: row?.id, shown: false },
    login: OWNER,
  };
  for (const part of ["show", "move", "details", "sync"]) {
    const path = `/projects/save/${part}`;
    const foreign = await request.post(path, { headers: { Origin: "http://evil.example" }, data });
    expect(foreign.status(), path).toBe(403);
    expect((await request.post(path, { data })).status(), path).toBe(403);
  }
  const [still] = await connection.sql<{ hidden: boolean }[]>`
    select hidden from projects where slug = ${TRAIL}`;
  expect(still?.hidden).toBe(false);
});

test("the switch saves at once, the tag follows and nothing is deployed", async ({ page }) => {
  await seed();
  await open(page);
  const toggle = page.getByRole("switch", { name: `Show ${MARGIN}` });
  await toggle.click();
  await expect(card(page, MARGIN)).toContainText("Hidden");
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await page.getByRole("switch", { name: `Show ${DOTFILES}` }).click();
  await expect(card(page, DOTFILES)).toContainText("New");
  await page.waitForTimeout(DEBOUNCE_SETTLED_MS);
  expect(hookCalls).toBe(0);
});

test("Earlier and Later work by keyboard and keep focus", async ({ page }) => {
  await seed();
  await open(page);
  const later = card(page, TRAIL).getByRole("button", { name: "Later" });
  await later.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => names(page)).toEqual([QUEUE, TRAIL, MARGIN, DOTFILES]);
  await expect(later).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect.poll(() => names(page)).toEqual([QUEUE, MARGIN, DOTFILES, TRAIL]);
  await expect(later).toBeFocused();
  await expect(later).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Enter");
  await expect.poll(stored).toEqual([QUEUE, MARGIN, DOTFILES, TRAIL]);
  const earlier = card(page, TRAIL).getByRole("button", { name: "Earlier" });
  await earlier.focus();
  await page.keyboard.press("Space");
  await expect.poll(() => names(page)).toEqual([QUEUE, MARGIN, TRAIL, DOTFILES]);
  await expect(earlier).toBeFocused();
  await expect.poll(stored).toEqual([QUEUE, MARGIN, TRAIL, DOTFILES]);
  await page.reload();
  expect(await names(page)).toEqual([QUEUE, MARGIN, TRAIL, DOTFILES]);
});

test("the drawer opens by keyboard, saves by itself and gives focus back", async ({ page }) => {
  await seed();
  await open(page);
  await card(page, TRAIL).getByRole("button", { name: TRAIL }).focus();
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("dialog");
  await expect(drawer).toBeVisible();
  await everywhere(page, "drawer");
  const title = own("Trail map");
  await drawer.getByLabel("Title").fill(title);
  await expect(words(page)).toHaveText("Unsaved changes");
  await expect(drawer.getByRole("status")).toHaveText("All edits saved");
  await drawer.getByRole("button", { name: "Add a link" }).click();
  await drawer.getByLabel("Link 1 name").fill("Docs");
  await drawer.getByLabel("Link 1 address").fill("http://example.com");
  await expect(drawer.getByText("Link 1 address must be an address")).toBeVisible();
  await everywhere(page, "drawer-problem");
  await drawer.getByLabel("Link 1 address").fill("https://example.com/docs");
  await drawer.getByRole("switch", { name: "Featured on the home page" }).click();
  await drawer.getByLabel("Status").selectOption("maintained");
  await expect(drawer.getByRole("status")).toHaveText("All edits saved");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const renamed = card(page, title);
  await expect(renamed.getByRole("button", { name: title })).toBeFocused();
  await page.reload();
  await renamed.click({ position: { x: 30, y: 90 } });
  const again = page.getByRole("dialog", { name: title });
  await expect(again.getByLabel("Link 1 address")).toHaveValue("https://example.com/docs");
  await expect(again.getByLabel("Status")).toHaveValue("maintained");
  await expect(again.getByRole("switch", { name: "Featured on the home page" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await again.getByRole("button", { name: "Done" }).click();
});

test("two tabs that edit one project get a conflict, then reload or overwrite", async ({
  page,
  context,
}) => {
  await seed();
  await open(page);
  const other = await context.newPage();
  await open(other);
  const opener = (tab: Page) => tab.locator(".adm-project", { hasText: QUEUE });
  const edit = async (tab: Page, title: string) => {
    if (!(await tab.getByRole("dialog").isVisible())) {
      await opener(tab).locator(".adm-project-open").click();
    }
    await tab.getByRole("dialog").getByLabel("Title").fill(title);
  };
  await edit(page, `${QUEUE} from the first tab`);
  await expect(page.getByRole("dialog").getByRole("status")).toHaveText("All edits saved");
  await edit(other, `${QUEUE} from the second tab`);
  await expect(other.getByRole("dialog")).toContainText("changed somewhere else");
  await expect(words(other)).toHaveText("Not saved. Changed elsewhere.");
  await everywhere(other, "conflict");
  await other.getByRole("button", { name: "Done" }).click();
  await expect(other.getByText("Changes to the details are not saved.")).toBeVisible();
  await expect(words(other)).toHaveText("Not saved. Changed elsewhere.");
  await opener(other).locator(".adm-project-open").click();
  await other.getByRole("button", { name: "Overwrite with mine" }).click();
  await expect(other.getByRole("dialog").getByRole("status")).toHaveText("All edits saved");
  await edit(page, `${QUEUE} stale again`);
  await expect(page.getByRole("dialog")).toContainText("changed somewhere else");
  await expect(words(page)).toHaveText("Not saved. Changed elsewhere.");
  page.once("dialog", (question) => void question.accept());
  await page.getByRole("button", { name: "Reload that version" }).click();
  await expect(opener(page).locator("h2")).toHaveText(`${QUEUE} from the second tab`);
});

test("a lost connection says so, puts the switch back and can be tried again", async ({ page }) => {
  await seed();
  await open(page);
  await page.route("**/projects/save/show", (route) => route.abort());
  const toggle = page.getByRole("switch", { name: `Show ${MARGIN}` });
  await toggle.click();
  await expect(card(page, MARGIN).getByRole("alert")).toContainText("may not be saved");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(words(page)).toHaveText("Not saved. Connection lost.");
  await expect(barHeard(page)).toHaveText("");
  await everywhere(page, "lost");
  await page.unroute("**/projects/save/show");
  await card(page, MARGIN).getByRole("button", { name: "Try again" }).click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(card(page, MARGIN).getByRole("alert")).toHaveCount(0);
  await expect(words(page)).toHaveText(SAVED);
  await expect(barHeard(page)).toHaveText("All edits saved");
});

test("a refused switch says the same thing on its card as the top bar", async ({ page }) => {
  await seed();
  await open(page);
  await page.route("**/projects/save/show", (route) => route.fulfill({ status: 403, body: "" }));
  await page.getByRole("switch", { name: `Show ${MARGIN}` }).click();
  await expect(card(page, MARGIN).getByRole("alert")).toContainText(
    "The dashboard refused this save. Open it again from its start link.",
  );
  await expect(words(page)).toHaveText("Not saved. The dashboard refused it.");
});

for (const width of [390, 768, 1440]) {
  test(`Done is fully in view in a drawer with a failed save at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 800 ? 844 : 900 });
    await seed();
    await open(page);
    await page.route("**/projects/save/details", (route) => route.abort());
    await page.locator(".adm-project-open").first().click();
    const drawer = page.getByRole("dialog");
    const done = drawer.getByRole("button", { name: "Done" });
    await drawer.getByLabel("Summary").fill("A change that cannot be sent.");
    await expect(drawer.locator(".adm-save-here p:not(.adm-hidden)")).toBeVisible();
    await expect(done).toBeInViewport({ ratio: 1 });
    await page.route("**/projects/save/details", (route) =>
      route.fulfill({ status: 403, body: "" }),
    );
    await expect(drawer.getByRole("button", { name: "Discard mine and reload" })).toBeInViewport({
      ratio: 1,
    });
    await expect(done).toBeInViewport({ ratio: 1 });
  });
}

test("two saves are one state, and a failed switch outlasts a good move", async ({ page }) => {
  await seed();
  await open(page);
  const releases: (() => void)[] = [];
  await page.route("**/projects/save/show", (route) => route.abort());
  await page.route("**/projects/save/move", async (route) => {
    await new Promise<void>((release) => releases.push(release));
    await route.continue();
  });
  await expect(words(page)).toHaveText(SAVED);
  await card(page, TRAIL).getByRole("button", { name: "Later" }).click();
  await expect(words(page)).toHaveText("Saving");
  await page.getByRole("switch", { name: `Show ${TRAIL}` }).click();
  await expect.poll(() => releases.length).toBe(1);
  releases[0]?.();
  await expect(card(page, TRAIL).getByRole("alert")).toContainText("may not be saved");
  await expect(words(page)).toHaveText("Not saved. Connection lost.");
  const moved = page.waitForResponse((each) => each.url().endsWith("/projects/save/move"));
  await card(page, TRAIL).getByRole("button", { name: "Earlier" }).click();
  await expect.poll(() => releases.length).toBe(2);
  releases[1]?.();
  expect((await moved).status()).toBe(200);
  await expect(card(page, TRAIL).getByRole("alert")).toContainText("may not be saved");
  await expect(words(page)).toHaveText("Not saved. Connection lost.");
});

test("the number follows a switch without a reload, and focus stays", async ({ page }) => {
  await seed();
  await open(page);
  const before = await waitingShown(page);
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  const toggle = page.getByRole("switch", { name: `Show ${MARGIN}` });
  await toggle.click();
  await expect.poll(() => waitingShown(page)).not.toBe(before);
  await expect(toggle).toBeFocused();
  const review = await (await page.request.get("/live/review")).json();
  expect(await waitingShown(page)).toBe(review.review.changes.length);
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
});

test("a second press before the first answer still ends at what the server holds", async ({
  page,
}) => {
  await seed();
  await add(SECRET, "A private one.", "Python", { visibility: "private" });
  await open(page);
  await page.route("**/projects/save/show", async (route) => {
    await new Promise((done) => setTimeout(done, 600));
    await route.continue();
  });
  const secret = page.getByRole("switch", { name: `Show ${SECRET}` });
  await secret.click();
  await secret.click();
  await expect(card(page, SECRET).getByRole("alert")).toContainText("cannot be switched on");
  await expect(secret).toHaveAttribute("aria-checked", "false");
});

test("projects that cannot be seen or read say why", async ({ page }) => {
  await seed();
  const gone = own("old-thing");
  await add(SECRET, "A private one.", "Python", { visibility: "private" });
  await add(gone, "Removed from GitHub.", "Rust", { visibility: "unknown" });
  const long = `${PREFIX} ${"long ".repeat(80)}`;
  await connection.sql`update projects set title_override = ${long} where slug = ${QUEUE}`;
  await connection.sql`update projects set withdrawn_at = now() where slug = ${MARGIN}`;
  await open(page);
  await expect(card(page, SECRET)).toContainText("Private on GitHub");
  await expect(card(page, gone)).toContainText("No longer public");
  await expect(card(page, MARGIN)).toContainText("Withdrawn");
  await expect(page.locator(".adm-project", { hasText: "long long" })).toContainText("Unreadable");
  await everywhere(page, "blocked");
  const secret = page.getByRole("switch", { name: `Show ${SECRET}` });
  await secret.click();
  await expect(secret).toHaveAttribute("aria-checked", "false");
  await secret.click();
  await expect(card(page, SECRET).getByRole("alert")).toContainText("cannot be switched on");
  await expect(secret).toHaveAttribute("aria-checked", "false");
});

test("an empty list says how to start", async ({ page }) => {
  test.skip((await foreignProjects()) > 0, "this database holds projects that are not the test's");
  await open(page);
  await expect(page.getByText("No projects yet.")).toBeVisible();
  await everywhere(page, "empty");
});

test("a sync fails, then runs and succeeds, and nothing is deployed", async ({ page }) => {
  await seed();
  await open(page);
  const account = page.getByRole("button", { name: /^Account: / });
  await expect(account).toHaveText(`Account: ${OWNER}`);
  await account.click();
  const field = page.getByLabel("GitHub name");
  await field.fill("");
  const button = page.getByRole("button", { name: /^(Sync now|Syncing)$/ });
  await button.click();
  await expect(page.getByRole("alert").filter({ hasText: "GitHub name" })).toBeVisible();
  await expect(field).toBeFocused();
  status = 404;
  await page.keyboard.type(OWNER);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "Check the name" })).toBeVisible();
  await everywhere(page, "sync-failed");

  status = 200;
  const fresh = own("fresh-repo");
  const listing = (id: number, name: string) => ({
    id,
    name,
    private: false,
    visibility: "public",
    owner: { login: OWNER, id: OWNER_ID },
    description: "Fresh.",
    language: "Go",
    fork: false,
    archived: false,
    topics: [],
  });
  listed = [listing(Date.now() * 100, fresh)];
  let answer = () => {};
  held = new Promise((done) => {
    answer = done;
  });
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveText("Syncing");
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await expect(button).toBeFocused();
  await everywhere(page, "syncing");
  answer();
  await expect(
    page.getByRole("status").filter({ hasText: "1 new and switched off" }),
  ).toBeVisible();
  await expect(page.getByRole("switch", { name: `Show ${fresh}` })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await expect(account).toHaveText(`Account: ${OWNER}`);
  await everywhere(page, "synced");
  await page.waitForTimeout(DEBOUNCE_SETTLED_MS);
  expect(hookCalls).toBe(0);
});
