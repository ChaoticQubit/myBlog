import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeAll, connect } from "@myblog/db/client";
import { expect, type Page, test } from "@playwright/test";
import { CONTACT_LOCK_KEY } from "../lib/profile.ts";
import { CONTENT_ROOT, TARGET_FILE } from "../playwright.config.ts";

const ABOUT = join(CONTENT_ROOT, "content", "about.md");
const ORIGIN = "http://admin.localhost:4100";

type Row = { kind: string; label: string; url: string; position: number; public: boolean };
let saved: Row[] = [];

test.beforeAll(async () => {
  const { sql } = connect("owner_admin");
  saved = [
    ...(await sql<
      Row[]
    >`select kind, label, url, position, public from contact_links order by position, id`),
  ];
});

test.afterAll(async () => {
  const { sql } = connect("owner_admin");
  await sql.begin(async (tx) => {
    await tx`delete from contact_links where true`;
    for (const r of saved) {
      await tx`insert into contact_links (kind, label, url, position, public) values (${r.kind}, ${r.label}, ${r.url}, ${r.position}, ${r.public})`;
    }
  });
  await closeAll();
  rmSync(CONTENT_ROOT, { recursive: true, force: true });
  rmSync(TARGET_FILE, { force: true });
});

function contact(page: Page) {
  return page.getByRole("group", { name: "Contact link 1", exact: true });
}

test.beforeEach(() => {
  writeFileSync(TARGET_FILE, "local\n");
  rmSync(CONTENT_ROOT, { recursive: true, force: true });
  mkdirSync(join(CONTENT_ROOT, "content"), { recursive: true });
  writeFileSync(ABOUT, '---\nname: "Sample Person"\nkeep_me: yes\n---\n\nBody text.\n');
});

test("the owner edits the profile and a contact link, and unknown keys survive", async ({
  page,
}) => {
  await page.goto("/profile");
  await page.getByLabel("Name", { exact: true }).fill("Edited Person");
  await page
    .getByRole("group", { name: "Handle 1", exact: true })
    .getByLabel("Text shown on the site")
    .fill("Site");
  await page
    .getByRole("group", { name: "Handle 1", exact: true })
    .getByLabel("Link")
    .fill("https://example.test/me");
  await contact(page).getByLabel("Text shown on the site").fill("Site");
  await contact(page).getByLabel("Link").fill("https://example.test/");
  await contact(page).getByLabel("Type").selectOption("web");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/profile\?status=saved-file-local/);
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Edited Person");
  await expect(contact(page).getByLabel("Link")).toHaveValue("https://example.test/");
  const file = readFileSync(ABOUT, "utf8");
  expect(file).toContain('name: "Edited Person"');
  expect(file).toContain("keep_me: yes");
  expect(file).toContain("https://example.test/me");
});

test("a file changed since the page was shown gets 409 and keeps the edit", async ({ page }) => {
  await page.goto("/profile");
  writeFileSync(ABOUT, '---\nname: "Changed on disk"\n---\n');
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/profile/save")),
    page.getByRole("button", { name: "Save" }).click(),
  ]);
  expect(response.status()).toBe(409);
  expect(readFileSync(ABOUT, "utf8")).toContain("Changed on disk");
});

test("a stale target and a foreign origin are refused", async ({ page, request }) => {
  await page.goto("/profile");
  writeFileSync(TARGET_FILE, "prod\n");
  const [stale] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/profile/save")),
    page.getByRole("button", { name: "Save" }).click(),
  ]);
  expect(stale.status()).toBe(409);
  writeFileSync(TARGET_FILE, "local\n");
  const foreign = await request.post("/profile/save", {
    headers: { Origin: "http://evil.test" },
    form: { displayedTarget: "local", token: "x", name: "A" },
  });
  expect(foreign.status()).toBe(403);
  const same = await request.post("/profile/save", {
    headers: { Origin: ORIGIN },
    form: { displayedTarget: "local", token: "x", name: "A" },
  });
  expect(same.status()).toBe(409);
});

test("a profile file that fails to load shows the error, no form, and is never overwritten", async ({
  page,
  request,
}) => {
  const broken =
    '---\nname: "Old"\nlong_bio: "Keep me"\nhandles:\n  - label: "A"\n    url: "http://a.test"\n---\n\nBody to keep.\n';
  writeFileSync(ABOUT, broken);
  await page.goto("/profile");
  await expect(page.getByText("cannot be loaded")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
  await expect(page.getByLabel("Name", { exact: true })).toHaveCount(0);
  const forced = await request.post("/profile/save", {
    headers: { Origin: ORIGIN },
    form: { displayedTarget: "local", name: "Typed" },
  });
  expect(forced.status()).toBe(409);
  expect(readFileSync(ABOUT, "utf8")).toBe(broken);
});

async function saveWhileLocked(page: Page, change: () => void) {
  const { sql } = connect("owner_admin");
  const answered = page.waitForResponse((r) => r.url().endsWith("/profile/save"));
  let clicking: Promise<void> = Promise.resolve();
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${CONTACT_LOCK_KEY})`;
    clicking = page.getByRole("button", { name: "Save" }).click();
    await page.waitForTimeout(600);
    change();
  });
  await clicking;
  return answered;
}

async function typeProfile(page: Page) {
  await page.goto("/profile");
  await page.getByLabel("Name", { exact: true }).fill("Typed Person");
  await contact(page).getByLabel("Text shown on the site").fill("Site");
  await contact(page).getByLabel("Link").fill("https://example.test/");
}

test("a file that moved mid-save keeps the typed text and the next save finishes it", async ({
  page,
}) => {
  await typeProfile(page);
  const response = await saveWhileLocked(page, () =>
    writeFileSync(ABOUT, '---\nname: "Moved on disk"\n---\n'),
  );
  expect(response.status()).toBe(409);
  await expect(page.getByRole("alert")).toContainText("contact links were saved");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Typed Person");
  await expect(contact(page).getByLabel("Link")).toHaveValue("https://example.test/");
  expect(readFileSync(ABOUT, "utf8")).toContain("Moved on disk");
  const [again] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/profile/save")),
    page.getByRole("button", { name: "Save" }).click(),
  ]);
  expect(again.status()).toBe(303);
  await expect(page).toHaveURL(/\/profile\?status=saved-file-local/);
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Typed Person");
  await expect(contact(page).getByLabel("Link")).toHaveValue("https://example.test/");
  expect(readFileSync(ABOUT, "utf8")).toContain("Typed Person");
});

test("a file that cannot be written answers 500 with the typed text kept", async ({ page }) => {
  await typeProfile(page);
  const response = await saveWhileLocked(page, () => {
    rmSync(ABOUT);
    mkdirSync(ABOUT);
  });
  expect(response.status()).toBe(500);
  await expect(page.getByRole("alert")).toContainText("contact links were saved");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Typed Person");
  await expect(contact(page).getByLabel("Link")).toHaveValue("https://example.test/");
  const { sql } = connect("owner_admin");
  const rows = await sql`select url from contact_links where url = 'https://example.test/'`;
  expect(rows.length).toBe(1);
});
