import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { CONTENT_ROOT, TARGET_FILE } from "../playwright.config.ts";

const DIR = join(CONTENT_ROOT, "content", "unfinished");
const ORIGIN = "http://admin.localhost:4100";

function entry(slug: string, published: boolean, extra = ""): string {
  return `---\ntitle: "Sample ${slug}"\nslug: ${slug}\nquestion: "Sample question?"\nstatus: paused\nlast_touched: 2026-01-01\npublished: ${published}\n${extra}---\n\nSample body.\n`;
}

function file(slug: string): string {
  return join(DIR, `${slug}.md`);
}

test.beforeEach(() => {
  writeFileSync(TARGET_FILE, "local\n");
  rmSync(CONTENT_ROOT, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
  writeFileSync(file("sample-live"), entry("sample-live", true));
  writeFileSync(file("sample-hidden"), entry("sample-hidden", false));
});

test.afterAll(() => {
  rmSync(CONTENT_ROOT, { recursive: true, force: true });
  rmSync(TARGET_FILE, { force: true });
});

test("lists published and hidden entries", async ({ page }) => {
  await page.goto("/unfinished");
  await expect(page.getByRole("article", { name: "sample-live" })).toContainText("Published");
  await expect(page.getByRole("article", { name: "sample-hidden" })).toContainText("Hidden");
});

test("withdraws and publishes an entry in content/unfinished", async ({ page }) => {
  await page.goto("/unfinished");
  await page
    .getByRole("article", { name: "sample-live" })
    .getByRole("button", { name: "Withdraw" })
    .click();
  await expect(page.getByRole("article", { name: "sample-live" })).toContainText("Hidden");
  expect(readFileSync(file("sample-live"), "utf8")).toContain("published: false");
  await page
    .getByRole("article", { name: "sample-hidden" })
    .getByRole("button", { name: "Publish" })
    .click();
  await expect(page.getByRole("article", { name: "sample-hidden" })).toContainText("Published");
  expect(readFileSync(file("sample-hidden"), "utf8")).toContain("published: true");
});

test("saves edited text", async ({ page }) => {
  await page.goto("/unfinished");
  const card = page.getByRole("article", { name: "sample-live" });
  await card
    .getByLabel("Entry text")
    .fill(entry("sample-live", true, 'next_experiment: "Again"\n'));
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card.getByLabel("Entry text")).toHaveValue(/next_experiment/);
  expect(readFileSync(file("sample-live"), "utf8")).toContain("next_experiment");
});

test("a change on disk since the page was shown gets 409 and is kept", async ({ page }) => {
  await page.goto("/unfinished");
  const other = entry("sample-live", true, 'next_experiment: "Elsewhere"\n');
  writeFileSync(file("sample-live"), other);
  const card = page.getByRole("article", { name: "sample-live" });
  const [response] = await Promise.all([
    page.waitForResponse((res) => res.url().endsWith("/unfinished/save")),
    card.getByRole("button", { name: "Withdraw" }).click(),
  ]);
  expect(response.status()).toBe(409);
  expect(readFileSync(file("sample-live"), "utf8")).toBe(other);
});

test("publish and withdraw with unsaved edits get 409 and write nothing", async ({ page }) => {
  await page.goto("/unfinished");
  for (const [slug, button] of [
    ["sample-live", "Withdraw"],
    ["sample-hidden", "Publish"],
  ] as const) {
    const card = page.getByRole("article", { name: slug });
    await card
      .getByLabel("Entry text")
      .fill(`${entry(slug, slug === "sample-live")}\nunsaved edit\n`);
    const [response] = await Promise.all([
      page.waitForResponse((res) => res.url().endsWith("/unfinished/save")),
      card.getByRole("button", { name: button }).click(),
    ]);
    expect(response.status()).toBe(409);
    expect(await response.text()).toContain("not saved");
    expect(readFileSync(file(slug), "utf8")).toBe(entry(slug, slug === "sample-live"));
    await page.goto("/unfinished");
  }
});

test("a changed target since the page was shown gets 409", async ({ page }) => {
  await page.goto("/unfinished");
  writeFileSync(TARGET_FILE, "prod\n");
  const [response] = await Promise.all([
    page.waitForResponse((res) => res.url().endsWith("/unfinished/save")),
    page
      .getByRole("article", { name: "sample-live" })
      .getByRole("button", { name: "Withdraw" })
      .click(),
  ]);
  expect(response.status()).toBe(409);
  expect(readFileSync(file("sample-live"), "utf8")).toBe(entry("sample-live", true));
});

test("refuses a foreign origin, an escaping slug and an unknown action", async ({ request }) => {
  const form = {
    displayedTarget: "local",
    slug: "sample-live",
    version: "0:x",
    action: "withdraw",
  };
  const foreign = await request.post("/unfinished/save", {
    form,
    headers: { Origin: "http://evil.example" },
    maxRedirects: 0,
  });
  expect(foreign.status()).toBe(403);
  const headers = { Origin: ORIGIN };
  const escaping = await request.post("/unfinished/save", {
    form: { ...form, slug: "../sample-live" },
    headers,
    maxRedirects: 0,
  });
  expect(escaping.status()).toBe(422);
  const unknown = await request.post("/unfinished/save", {
    form: { ...form, action: "delete" },
    headers,
    maxRedirects: 0,
  });
  expect(unknown.status()).toBe(400);
  expect(readFileSync(file("sample-live"), "utf8")).toBe(entry("sample-live", true));
});
