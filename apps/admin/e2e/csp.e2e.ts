import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect as openSocket } from "node:net";
import { connect } from "@myblog/db/client";
import type { Page } from "@playwright/test";
import sharp from "sharp";
import { samplePdf } from "../../../fixtures/resume-pdf.ts";
import { LOCAL_DB_URL, TARGET_FILE } from "../playwright.config.ts";
import { expect, test } from "./csp-watch.ts";

const PREFIX = "e2e-csp";
const POLICY_START = "default-src 'none'; script-src 'self' 'nonce-";

const SCREENS = [
  "/",
  "/writing",
  "/writing/new",
  "/projects",
  "/shelf",
  "/images",
  "/profile",
  "/resume",
  "/design",
  "/settings",
  "/settings/connections",
  "/settings/site",
  "/unfinished",
  "/persona",
  "/health",
  "/live",
];

let owner: ReturnType<typeof connect>;

async function clear(): Promise<void> {
  const { sql } = owner;
  await sql`delete from projects where slug like ${`${PREFIX}%`}`;
  await sql`delete from repositories where owner = ${PREFIX}`;
  await sql`delete from media_assets where name like ${`${PREFIX}%`}`;
  await sql`delete from blobs b where b.mime = 'image/webp'
    and not exists (select from media_variants v where v.blob_hash = b.hash)
    and not exists (select from snapshots s where b.hash = any (s.blobs))`;
  await sql`delete from resume_pdfs`;
}

test.beforeAll(async () => {
  writeFileSync(TARGET_FILE, "local\n");
  owner = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: LOCAL_DB_URL });
  await clear();
  const { sql } = owner;
  const [repository] = await sql<{ id: string }[]>`
    insert into repositories (github_id, owner, owner_id, name, full_name, html_url, description,
      language, observed_visibility)
    values (${Date.now()}, ${PREFIX}, 990078, ${PREFIX}, ${`${PREFIX}/${PREFIX}`},
      ${`https://github.com/${PREFIX}/${PREFIX}`}, 'Sample.', 'Go', 'public')
    returning id::text as id`;
  await sql`insert into projects (slug, repository_id, position)
    select ${PREFIX}, ${repository?.id ?? ""}, coalesce(max(position), 0) + 1 from projects`;
});

test.afterAll(async () => {
  await clear();
  await owner.sql.end({ timeout: 5 });
});

async function visit(page: Page, path: string): Promise<void> {
  const response = await page.goto(path, { waitUntil: "networkidle" });
  expect(response?.status(), path).toBe(200);
  expect(response?.headers()["content-security-policy"], path).toContain(POLICY_START);
  await expect(page.locator("h1").filter({ visible: true }).first()).toBeVisible();
}

async function opensDrawer(page: Page, path: string, opener: string): Promise<void> {
  await visit(page, path);
  await page.locator(opener).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.waitForLoadState("networkidle");
}

test("every screen runs inside the policy", async ({ page }) => {
  for (const path of SCREENS) await visit(page, path);
  await visit(page, "/");
  await page.getByRole("link", { name: "Shelf", exact: true }).click();
  await expect(page).toHaveURL(/\/shelf$/);
  await page.waitForLoadState("networkidle");
});

test("an unknown address shows its page under the policy", async ({ page, problems }) => {
  const response = await page.goto("/no-such/screen", { waitUntil: "networkidle" });
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
  expect(problems.filter((line) => !line.includes("404"))).toEqual([]);
  problems.length = 0;
});

test("drawers run inside the policy", async ({ page }) => {
  await opensDrawer(page, "/shelf", "button:has-text('Add to shelf')");
  await opensDrawer(page, "/settings/connections", "[aria-label$='key for Vercel']");
  await opensDrawer(page, "/projects", ".adm-project-open");
  await visit(page, "/images");
  const picture = await sharp({
    create: { width: 320, height: 200, channels: 3, background: "#2f4b73" },
  })
    .png()
    .toBuffer();
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name: `${PREFIX}.png`, mimeType: "image/png", buffer: picture });
  await page.locator(".adm-images-grid button").filter({ hasText: PREFIX }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const source = await page.getByRole("dialog").locator("img").getAttribute("src");
  await opensDrawer(page, "/", "a[href='/live']:has-text('Make it live')");

  const opened = await page.goto(source ?? "");
  expect(opened?.headers()["content-type"]).toContain("image/");
  expect(opened?.headers()["content-security-policy"]).toContain(POLICY_START);
});

test("a stored PDF is served with the policy", async ({ page }) => {
  await visit(page, "/resume");
  await page.locator('input[type="file"]').setInputFiles({
    name: `${PREFIX}.pdf`,
    mimeType: "application/pdf",
    buffer: Buffer.from(await samplePdf(1, PREFIX)),
  });
  await page.getByRole("button", { name: "Upload" }).click();
  const link = page.getByRole("row", { name: new RegExp(PREFIX) }).getByRole("link");
  const response = await page.request.get((await link.getAttribute("href")) ?? "");
  expect(response.headers()["content-type"]).toBe("application/pdf");
  expect(response.headers()["content-security-policy"]).toContain(POLICY_START);
});

test("injected scripts and pictures from elsewhere are blocked", async ({ page, problems }) => {
  const asked: string[] = [];
  const other = createServer((request, response) => {
    asked.push(request.url ?? "");
    response.writeHead(200, { "Content-Type": "text/javascript" });
    response.end("window.injected = 'remote'");
  });
  await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
  const address = other.address();
  const elsewhere = `http://127.0.0.1:${typeof address === "object" ? address?.port : 0}`;
  try {
    await visit(page, "/");
    await page.evaluate((from) => {
      const inline = document.createElement("script");
      inline.textContent = "window.injected = 'inline'";
      document.body.append(inline);
      const remote = document.createElement("script");
      remote.src = `${from}/script.js`;
      document.body.append(remote);
      const holder = document.createElement("div");
      holder.innerHTML = `<button onclick="window.injected = 'handler'">x</button><img src="${from}/picture.png" alt="">`;
      document.body.append(holder);
      holder.querySelector("button")?.click();
    }, elsewhere);
    const seen = () => problems.filter((line) => line.startsWith("violation ")).join("\n");
    await expect.poll(seen).toMatch(/violation script-src\S* inline/);
    await expect.poll(seen).toContain("violation script-src-attr inline");
    await expect.poll(seen).toContain(`${elsewhere}/script.js`);
    await expect.poll(seen).toContain(`violation img-src ${elsewhere}/picture.png`);
    expect(await page.evaluate(() => (window as { injected?: string }).injected)).toBeUndefined();
    expect(asked).toEqual([]);
    problems.length = 0;
  } finally {
    other.close();
  }
});

test("without the key the refusal is readable and carries the policy", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  const response = await page.goto(`${baseURL}/`);
  expect(response?.status()).toBe(403);
  expect(response?.headers()["content-security-policy"]).toContain(POLICY_START);
  await expect(page.locator("body")).toHaveText("Forbidden");
  await expect(page.locator("body")).toBeVisible();
  await context.close();
});

test("a request with two Host headers is refused with the policy", async () => {
  const answer = await new Promise<string>((done, fail) => {
    const socket = openSocket(4100, "127.0.0.1", () => {
      socket.write("GET / HTTP/1.1\r\nHost: admin.localhost:4100\r\nHost: other\r\n\r\n");
    });
    let text = "";
    socket.on("data", (chunk) => {
      text += chunk;
    });
    socket.on("end", () => done(text));
    socket.on("error", fail);
  });
  expect(answer).toContain("HTTP/1.1 400");
  expect(answer.toLowerCase()).toContain(`content-security-policy: ${POLICY_START}`);
});
