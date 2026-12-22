import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { connect } from "@myblog/db/client";
import { unlabelledControls } from "@myblog/ui/lib/label-check";
import { expect, type Page, test } from "@playwright/test";
import { CONTENT_ROOT, TARGET_FILE, WRITING_ROOT } from "../playwright.config.ts";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const PAGES = [
  "/",
  "/writing",
  "/shelf",
  "/unfinished",
  "/projects",
  "/profile",
  "/resume",
  "/persona",
  "/health",
  "/writing/new",
  "/writing/a-clean-install-is-a-useful-constraint?place=content",
];
const AUDIT_DIR = process.env.AUDIT_DIR ?? "";

const FIXTURES = new URL("../../../fixtures/", import.meta.url);
const PREFIX = "e2e-clarity";

function seedFiles(): void {
  rmSync(CONTENT_ROOT, { recursive: true, force: true });
  rmSync(WRITING_ROOT, { recursive: true, force: true });
  mkdirSync(join(CONTENT_ROOT, "content", "unfinished"), { recursive: true });
  mkdirSync(join(WRITING_ROOT, "content", "writing"), { recursive: true });
  cpSync(new URL("about.md", FIXTURES), join(CONTENT_ROOT, "content", "about.md"));
  cpSync(new URL("unfinished", FIXTURES), join(CONTENT_ROOT, "content", "unfinished"), {
    recursive: true,
  });
  cpSync(new URL("essays", FIXTURES), join(WRITING_ROOT, "content", "writing"), {
    recursive: true,
  });
}

async function seedRows(): Promise<void> {
  const owner = connect("owner_admin");
  await owner.sql`insert into media_entries (kind, title, creator, position, private)
    values ('book', ${`${PREFIX} sample book`}, 'Sample Author', 1, true)`;
  await owner.sql`insert into persona_facts (label, body, audience)
    values (${`${PREFIX} sample fact`}, 'A synthetic fact used only by tests.', 'private')`;
  await owner.sql`insert into contact_links (kind, label, url, position, public)
    values ('github', ${`${PREFIX} sample`}, 'https://github.com/sample-person', 0, false)`;
  const [repository] = await owner.sql`insert into repositories
    (github_id, owner, name, full_name, html_url, description, observed_visibility)
    values (990001, 'sample-person', ${`${PREFIX}-repo`}, ${`sample-person/${PREFIX}-repo`},
      'https://github.com/sample-person/e2e-clarity-repo', 'A synthetic repository.', 'public')
    returning id`;
  await owner.sql`insert into projects (slug, repository_id, position, hidden)
    values (${`${PREFIX}-repo`}, ${repository?.id ?? 0}, 1, true)`;
  await owner.close();
}

async function clearRows(): Promise<void> {
  const owner = connect("owner_admin");
  await owner.sql`delete from media_entries where title like ${`${PREFIX}%`}`;
  await owner.sql`delete from persona_facts where label like ${`${PREFIX}%`}`;
  await owner.sql`delete from contact_links where label like ${`${PREFIX}%`}`;
  await owner.sql`delete from projects where slug like ${`${PREFIX}%`}`;
  await owner.sql`delete from repositories where github_id = 990001`;
  await owner.close();
}

test.beforeAll(async () => {
  writeFileSync(TARGET_FILE, "local\n");
  seedFiles();
  await clearRows();
  await seedRows();
});

test.afterAll(async () => {
  await clearRows();
  rmSync(CONTENT_ROOT, { recursive: true, force: true });
  rmSync(WRITING_ROOT, { recursive: true, force: true });
  rmSync(TARGET_FILE, { force: true });
});

async function withoutHint(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        "main input:not([type=hidden]), main select, main textarea",
      ),
    )
      .filter((el) => !el.getAttribute("aria-describedby"))
      .map((el) => `${el.tagName.toLowerCase()}[name=${el.getAttribute("name") ?? ""}]: no hint`),
  );
}

for (const path of PAGES) {
  test.describe(`clarity of ${path}`, () => {
    test("every control has a visible label tied by for and id, and a placeholder", async ({
      page,
    }) => {
      const res = await page.goto(path);
      expect(res?.status()).toBe(200);
      const problems = unlabelledControls(await page.content());
      if (AUDIT_DIR) {
        mkdirSync(AUDIT_DIR, { recursive: true });
        const name = path === "/" ? "home" : path.slice(1).split("?")[0]?.replaceAll("/", "-");
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.screenshot({ path: join(AUDIT_DIR, `${name}.png`), fullPage: true });
        writeFileSync(
          join(AUDIT_DIR, `${name}.json`),
          JSON.stringify([...problems, ...(await withoutHint(page))], null, 2),
        );
        return;
      }
      expect(problems).toEqual([]);
    });

    for (const theme of ["dark", "light"] as const) {
      test(`passes axe WCAG 2.2 AA in the ${theme} theme`, async ({ page }) => {
        test.skip(AUDIT_DIR !== "", "audit run");
        await page.goto(path);
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        await page.evaluate(() =>
          Promise.all(document.getAnimations().map((animation) => animation.finished)),
        );
        const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
        const summary = violations.map((violation) => ({
          id: violation.id,
          nodes: violation.nodes.map((node) => node.target.join(" ")),
        }));
        expect(summary).toEqual([]);
      });
    }
  });
}

test.describe("after a save", () => {
  test("the shelf says the change is saved and when visitors see it", async ({ page }) => {
    await page.goto("/shelf");
    await page.getByRole("button", { name: "Add to shelf" }).click();
    const drawer = page.getByRole("dialog");
    await drawer.getByLabel("Title", { exact: true }).fill(`${PREFIX} notice book`);
    await expect(drawer.getByRole("status")).toHaveText("Saved", { timeout: 10_000 });
    await expect(drawer).toContainText("Visitors cannot see this.");
    await drawer.getByRole("switch", { name: "Show to visitors" }).click();
    await expect(drawer).toContainText("Visitors see this after the next Make it live.");
    await expect(drawer.getByRole("status")).toHaveText("Saved", { timeout: 10_000 });
  });

  test("the profile says the file was saved and how to publish it", async ({ page }) => {
    await page.goto("/profile");
    await page.getByLabel("Name", { exact: true }).fill("Edited Sample Person");
    await page.getByRole("button", { name: "Save profile" }).click();
    const notice = page.getByTestId("notice");
    await expect(notice).toContainText("Saved to the file in your checkout");
    await expect(notice).toContainText("bun run publish");
  });

  test("removing a contact row never switches another link public", async ({ page }) => {
    await page.goto("/profile");
    const second = page.getByRole("group", { name: "Contact link 2", exact: true });
    await second.getByLabel("Text shown on the site").fill(`${PREFIX} second`);
    await second.getByLabel("Link").fill("https://example.test/second");
    await second.getByLabel("Show on the public Contact page").check();
    await page.getByRole("button", { name: "Remove contact link 1" }).click();
    await page.getByRole("button", { name: "Save profile" }).click();
    await expect(page.getByTestId("notice")).toContainText("Saved");
    const owner = connect("owner_admin");
    const rows = await owner.sql`select label, public from contact_links
      where label like ${`${PREFIX}%`} order by position`;
    await owner.close();
    expect(rows.map((row) => [row.label, row.public])).toEqual([[`${PREFIX} second`, true]]);
  });

  test("adding a handle row gives a new labelled pair", async ({ page }) => {
    await page.goto("/profile");
    const before = await page.getByRole("button", { name: /^Remove handle/ }).count();
    await page.getByRole("button", { name: "Add a handle" }).click();
    await expect(page.getByRole("button", { name: /^Remove handle/ })).toHaveCount(before + 1);
    expect(unlabelledControls(await page.content())).toEqual([]);
  });
});
