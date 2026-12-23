import { createHash, randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { connect } from "@myblog/db/client";
import { diff } from "@myblog/site/diff";
import { DEFAULT_FEATURES, type Features } from "@myblog/site/features";
import { readLive } from "@myblog/site/live";
import { release } from "@myblog/site/release";
import { DEFAULT_SITE_DESIGN, DEFAULT_SITE_IDENTITY, SITE_KEYS } from "@myblog/site/settings";
import { readWorking } from "@myblog/site/working";
import type { FrameLocator, Page } from "@playwright/test";
import sharp from "sharp";
import { expect, test } from "./csp-watch.ts";

const PREFIX = "e2e-preview";
const [OLD, NEW] = [`${PREFIX} first title`, `${PREFIX} changed title`];
const PICTURE = `${PREFIX} unreleased picture`;
const PDF = Buffer.from(`%PDF-1.4\n% ${PREFIX}\n%%EOF\n`);

type Sql = ReturnType<typeof connect>["sql"];

async function owner<T>(run: (connection: ReturnType<typeof connect>) => Promise<T>): Promise<T> {
  const connection = connect("owner_admin");
  try {
    return await run(connection);
  } finally {
    await connection.close();
  }
}

const set = (sql: Sql, key: string, value: unknown) =>
  sql`insert into settings (key, value, public)
    values (${key}, ${JSON.stringify(value)}::text::jsonb, true)
    on conflict (key) do update set value = excluded.value, public = true`;

const features = (over: Partial<Features>) =>
  owner(({ sql }) => set(sql, SITE_KEYS.features, { ...DEFAULT_FEATURES, shelf: true, ...over }));

/**
 * Ships this spec's own entries and the site settings it sets, plus what a very first release
 * cannot do without. Anything else that is waiting stays waiting.
 */
const publish = () =>
  owner(async (connection) => {
    const working = await readWorking(connection);
    const live = await readLive(connection);
    const mine = diff(working.snapshots, live, working.problems).filter(
      ({ kind, title }) =>
        kind === "site" ||
        kind === "resume_pdf" ||
        (kind === "shelf" && title.startsWith(PREFIX)) ||
        (kind === "profile" && live.every((item) => item.kind !== "profile")),
    );
    if (mine.length === 0) return;
    expect(await release(connection, mine, null)).toMatchObject({ ok: true });
  });

const KEYS = [SITE_KEYS.features, SITE_KEYS.identity, SITE_KEYS.design];
type Row = { key: string; value: string; public: boolean };
let settings: Row[] = [];
let resume: number | undefined;
let body = "";
let asset = "";

async function clear(sql: Sql): Promise<void> {
  await sql`delete from media_entries where title like ${`${PREFIX}%`}`;
  await sql`delete from resume_pdfs where filename like ${`${PREFIX}%`}`;
  if (body !== "") await sql`update profile set body = ${body}::text::jsonb`;
  await sql`delete from media_assets where name = ${PICTURE}`;
}

test.beforeAll(async () => {
  const picture = await sharp({
    create: { width: 40, height: 30, channels: 3, background: "#2a6f5b" },
  })
    .png()
    .toBuffer();
  const hash = createHash("sha256").update(picture).digest("hex");
  asset = randomUUID();
  await owner(async ({ sql }) => {
    await clear(sql);
    settings = await sql<Row[]>`
      select key, value::text as value, public from settings where key in ${sql(KEYS)}`;
    const [active] = await sql<{ id: number }[]>`select id from resume_pdfs where active`;
    resume = active?.id;
    await set(sql, SITE_KEYS.identity, DEFAULT_SITE_IDENTITY);
    await set(sql, SITE_KEYS.design, DEFAULT_SITE_DESIGN);
    await sql`insert into profile (name, body)
      values ('Sample Person', '{"version": 1, "blocks": []}') on conflict (id) do nothing`;
    const [row] = await sql<{ body: string }[]>`select body::text as body from profile`;
    body = row?.body ?? "";
  });
  await features({});
  await owner(async ({ sql }) => {
    await sql`insert into media_entries (kind, title, private) values ('book', ${OLD}, false)`;
    await sql`update resume_pdfs set active = false where active`;
    await sql`insert into resume_pdfs
      (filename, content, sanitized, pages, approved_at, activated_at, active)
      values (${`${PREFIX}.pdf`}, ${PDF}, true, 1, now(), now(), true)`;
  });
  await publish();
  await owner(async ({ sql }) => {
    await sql`update media_entries set title = ${NEW} where title = ${OLD}`;
    await sql`insert into blobs (hash, mime, bytes) values (${hash}, 'image/png', ${picture})
      on conflict do nothing`;
    await sql`insert into media_assets (id, name, alt) values (${asset}, ${PICTURE}, ${PICTURE})`;
    await sql`insert into media_variants (asset_id, width, height, blob_hash)
      values (${asset}, 40, 30, ${hash})`;
    const image = { type: "image", id: "pic", assetId: asset, alt: PICTURE, size: "text" };
    await sql`update profile
      set body = ${JSON.stringify({ version: 1, blocks: [image] })}::text::jsonb`;
  });
});

test.afterAll(async () => {
  await owner(async ({ sql }) => {
    await clear(sql);
    if (resume !== undefined) await sql`update resume_pdfs set active = true where id = ${resume}`;
    await sql`delete from settings where key in ${sql(KEYS)}`;
    for (const row of settings) {
      await sql`insert into settings (key, value, public)
        values (${row.key}, ${row.value}::text::jsonb, ${row.public})`;
    }
  });
  await publish();
});

const dialog = (page: Page) => page.getByRole("dialog", { name: "Site preview" });
const site = (page: Page): FrameLocator => page.frameLocator("iframe[title='Site preview']");
const button = (page: Page) => page.getByRole("button", { name: "Preview", exact: true });
const version = (page: Page, name: "With your changes" | "Live now") =>
  page.getByRole("button", { name, exact: true });
const menu = (page: Page) => site(page).getByRole("navigation").first();

async function open(page: Page): Promise<void> {
  await page.goto("/");
  await button(page).click();
  await expect(site(page).getByRole("heading", { level: 1 })).toBeVisible();
}

async function visit(page: Page, name: string): Promise<void> {
  await menu(page).getByRole("link", { name, exact: true }).click();
  await expect(menu(page).getByRole("link", { name, exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
}

/** Puts a link into the shown page and follows it, as a link of an essay would be. */
async function follow(page: Page, href: string, name: string): Promise<void> {
  await site(page)
    .locator("main")
    .evaluate(
      (element, to) => {
        const link = document.createElement("a");
        link.href = to.href;
        link.textContent = to.name;
        element.prepend(link);
      },
      { href, name },
    );
  await site(page).getByRole("link", { name, exact: true }).click();
}

test("a changed title shows with your changes only, and the flip keeps the page", async ({
  page,
}) => {
  await open(page);
  await visit(page, "Shelf");
  await expect(site(page).getByText(NEW)).toBeVisible();
  await expect(site(page).getByText(OLD)).toHaveCount(0);
  await version(page, "Live now").click();
  await expect(site(page).getByText(OLD)).toBeVisible();
  await expect(site(page).getByText(NEW)).toHaveCount(0);
  await expect(version(page, "Live now")).toHaveAttribute("aria-pressed", "true");
});

test("an unreleased picture is drawn from the working copy", async ({ page }) => {
  await open(page);
  await visit(page, "About");
  const picture = site(page).getByRole("img", { name: PICTURE });
  await expect(picture).toBeVisible();
  await expect
    .poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  await version(page, "Live now").click();
  await expect(site(page).getByRole("heading", { level: 1 })).toBeVisible();
  await expect(picture).toHaveCount(0);
});

test("a feature turned off is gone with your changes and still there live", async ({ page }) => {
  await features({ shelf: false });
  try {
    await open(page);
    await expect(menu(page).getByRole("link", { name: "Shelf" })).toHaveCount(0);
    await version(page, "Live now").click();
    await expect(menu(page).getByRole("link", { name: "Shelf" })).toBeVisible();
  } finally {
    await features({});
  }
});

test("links stay inside, and search and links out say where they work", async ({ page }) => {
  const sent: string[] = [];
  page.on("request", (request) => {
    const { host, pathname } = new URL(request.url());
    if (host !== "admin.localhost:4100" || pathname.startsWith("/api/")) sent.push(request.url());
  });
  await open(page);
  const notice = site(page).locator("#preview-notice");
  await follow(page, "https://elsewhere.example/", "Elsewhere");
  await expect(notice).toHaveText("This link leaves your site. It works on the live site.");
  await expect(menu(page)).toBeVisible();

  await site(page)
    .getByRole("button", { name: /search/i })
    .first()
    .click();
  await site(page).getByRole("searchbox").fill("notebook");
  await expect(notice).toHaveText("Search works on the live site.");
  await expect(notice).toBeVisible();
  expect(sent).toEqual([]);
});

test("the résumé is downloaded from the working copy", async ({ page }) => {
  await open(page);
  await follow(page, "/resume", "The résumé page");
  const link = site(page).locator("a[href='/resume.pdf']").first();
  await expect(link).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  expect(Buffer.concat(chunks).toString()).toBe(PDF.toString());
});

test("the keyboard opens it, and focus comes back to the button", async ({ page }) => {
  await page.goto("/");
  await button(page).focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  await expect(site(page).getByRole("heading", { level: 1 })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(button(page)).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(site(page).getByRole("heading", { level: 1 })).toBeVisible();
  await menu(page).getByRole("link").first().focus();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(button(page)).toBeFocused();

  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Close" }).click();
  await expect(button(page)).toBeFocused();
});

test("the open preview has no accessibility violation", async ({ page }) => {
  await open(page);
  const found = await new AxeBuilder({ page }).include("dialog.adm-preview").analyze();
  expect(found.violations.map(({ id, nodes }) => `${id} ${nodes[0]?.target.join(" ")}`)).toEqual(
    [],
  );
});

test("Preview first opens it over the drawer and gives focus back", async ({ page }) => {
  await page.goto("/");
  await page.locator('.adm-actions a[href="/live"]').click();
  const drawer = page.locator("dialog.adm-drawer[open]");
  const first = drawer.getByRole("button", { name: "Preview first" });
  await first.click();
  await expect(site(page).getByRole("heading", { level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(drawer).toBeVisible();
  await expect(first).toBeFocused();
});

test("the Design screen has the preview beside its card", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/design");
  await expect(site(page).getByRole("heading", { level: 1 })).toBeVisible();
  const card = await page.locator(".adm-controls").boundingBox();
  const preview = await page.locator(".adm-preview-beside").boundingBox();
  expect(preview?.x ?? 0).toBeGreaterThan((card?.x ?? 0) + (card?.width ?? 0));
  expect(preview?.y).toBe(card?.y);
  const heading = await page.locator(".adm-controls legend").first().boundingBox();
  expect(Math.round((heading?.y ?? 0) - (card?.y ?? 0))).toBe(21);
});

test("a choice on the Design screen is drawn beside it, also after the site's own switch was used", async ({
  page,
}) => {
  await page.goto("/design");
  const root = site(page).locator("html");
  const colour = () =>
    menu(page)
      .getByRole("link", { name: "Home", exact: true })
      .evaluate((link) => getComputedStyle(link).color);
  await expect(root).toHaveAttribute("data-theme", "dark");
  const before = await colour();
  await page.getByRole("radio", { name: "Moss" }).check();
  await expect.poll(colour).toBe("rgb(169, 193, 129)");
  expect(before).not.toBe("rgb(169, 193, 129)");

  await site(page).getByRole("button", { name: "Dark mode" }).click();
  await expect(root).toHaveAttribute("data-theme", "light");
  await visit(page, "Shelf");
  await expect(root).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(root).toHaveAttribute("data-theme", "dark");

  await site(page).getByRole("button", { name: "Dark mode" }).click();
  await site(page).getByRole("button", { name: "Dark mode" }).click();
  await page.getByRole("button", { name: "Light" }).click();
  await expect(root).toHaveAttribute("data-theme", "light");
});

test.describe("from outside", () => {
  test("an address without the key is refused", async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    for (const path of ["/preview/changes", "/preview/live/shelf", "/preview/changes/resume.pdf"]) {
      const answer = await context.request.get(`http://admin.localhost:4100${path}`);
      expect([path, answer.status()]).toEqual([path, 403]);
      expect(await answer.text()).not.toContain(PREFIX);
    }
    await context.close();
  });

  test("a tab of its own is refused", async ({ page, problems }) => {
    const answer = await page.goto("/preview/changes");
    expect(answer?.status()).toBe(403);
    problems.length = 0;
  });

  test("another site cannot frame it", async ({ page, problems }) => {
    await page.route("http://other.example/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<iframe src="http://admin.localhost:4100/preview/changes/shelf"></iframe>',
      }),
    );
    await page.goto("http://other.example/", { waitUntil: "networkidle" });
    await expect(page.frameLocator("iframe").getByText(PREFIX)).toHaveCount(0);
    const answer = await page.request.get("/preview/changes");
    expect(answer.headers()["content-security-policy"]).toContain("frame-ancestors 'self'");
    problems.length = 0;
  });
});
