import { writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import postgres from "postgres";
import {
  bombPdf,
  dagPdf,
  encryptedPdf,
  LEAK_MARKERS,
  largePdf,
  leakyPdf,
  sharedSubtreePdf,
} from "../../../fixtures/resume-adversarial.ts";
import { samplePdf } from "../../../fixtures/resume-pdf.ts";
import { ADMIN_KEY, TARGET_FILE } from "../playwright.config.ts";
import { expect, test } from "./csp-watch.ts";

const url = process.env.DATABASE_URL_OWNER_ADMIN ?? "";
const sql = postgres(url, { max: 1, onnotice: () => {} });
const ORIGIN = { Origin: "http://admin.localhost:4100" };
const SAVED = "All edits saved";

const OWNED = ["profile", "contact_links", "resume_entries", "resume_pdfs"];
const kept = new Map<string, string>();

test.beforeAll(async () => {
  if (!/^postgres:\/\/owner_admin:[^@]*@(127\.0\.0\.1|localhost|db):/.test(url)) {
    throw new Error("the About you e2e only runs against a local owner_admin database");
  }
  for (const table of OWNED) {
    const [row] = await sql`select coalesce(jsonb_agg(to_jsonb(t)), '[]')::text as rows
      from ${sql(table)} t`;
    kept.set(table, String(row?.rows));
  }
});

async function restore() {
  if (kept.size !== OWNED.length) return;
  await clear();
  for (const table of OWNED) {
    const columns = await sql`select column_name from information_schema.columns
      where table_schema = 'public' and table_name = ${table} and is_generated = 'NEVER'`;
    const names = sql(columns.map((column) => String(column.column_name)));
    await sql`insert into ${sql(table)} (${names}) overriding system value
      select ${names} from jsonb_populate_recordset(null::${sql(table)},
        ${kept.get(table) ?? "[]"}::text::jsonb)`;
  }
}

async function clear() {
  await sql`delete from resume_pdfs`;
  await sql`delete from resume_entries where true`;
  await sql`delete from contact_links where true`;
  await sql`delete from profile`;
}

test.beforeEach(async () => {
  writeFileSync(TARGET_FILE, "local\n");
  await clear();
});

test.afterAll(async () => {
  await restore();
  await sql.end({ timeout: 5 });
});

const fill = () =>
  sql`insert into profile (name, short_bio) values ('Sample Person', 'Builds samples.')`;
const saved = (page: Page) =>
  expect(page.locator(".adm-save-words")).toHaveText(SAVED, { timeout: 15_000 });
const fold = async (page: Page, title: string) => {
  await page.locator("summary", { hasText: title }).click();
  return page.locator("details", { has: page.locator("summary", { hasText: title }) });
};
const card = (page: Page) => page.locator(".adm-span-5");
const picker = (page: Page) => card(page).locator('input[type="file"]');
const email = (page: Page) => page.getByRole("textbox", { name: "Contact email", exact: true });

async function upload(page: Page, name: string, bytes: Uint8Array) {
  await picker(page).setInputFiles({
    name,
    mimeType: "application/pdf",
    buffer: Buffer.from(bytes),
  });
}

const placed = (page: Page) =>
  expect(card(page).getByRole("status")).toHaveText("The new file is in place.", {
    timeout: 30_000,
  });

test("the first fill in is stored, and nothing filled in says so", async ({ page }) => {
  await page.goto("/about");
  await expect(page.getByRole("heading", { name: "About you", level: 1 })).toBeVisible();
  await expect(page.getByText("Shown on your home, About and Contact pages.")).toBeVisible();
  await expect(card(page).getByText("No résumé yet.")).toBeVisible();
  await page.getByLabel("Name").fill("Sample Person");
  await saved(page);
  await page.getByLabel("One line about you").fill("Builds samples.");
  await email(page).fill("hello@site.example");
  await saved(page);
  await expect
    .poll(async () => [...(await sql`select name, short_bio from profile`)])
    .toEqual([{ name: "Sample Person", short_bio: "Builds samples." }]);
  await expect
    .poll(async () => [...(await sql`select kind, label, url, public from contact_links`)])
    .toEqual([{ kind: "email", label: "Email", url: "mailto:hello@site.example", public: true }]);
  await page.reload();
  await expect(email(page)).toHaveValue("hello@site.example");
});

test("everything below the mockup is edited and stored", async ({ page }) => {
  await fill();
  await page.goto("/about");

  const intro = await fold(page, "Longer introduction");
  await intro.getByLabel("A few paragraphs about you").fill("A longer story.\n\nAnd more.");

  const links = await fold(page, "Links");
  await links.getByRole("button", { name: "Add a link" }).click();
  await links.getByLabel("Words to show").fill("GitHub");
  await links.getByLabel("Link", { exact: true }).fill("https://github.example/sample");

  const ways = await fold(page, "Other ways to contact you");
  await ways.getByRole("button", { name: "Add a contact" }).click();
  await ways.getByLabel("Words to show").fill("Elsewhere");
  await ways.getByLabel("Address").fill("https://elsewhere.example/sample");

  const words = await fold(page, "About page text");
  await words.getByRole("textbox", { name: "About page text" }).click();
  await page.keyboard.type("Words for the About page.");
  await expect(words.getByRole("textbox", { name: "Title" })).toHaveCount(0);

  const entries = await fold(page, "Résumé entries");
  await entries.getByRole("button", { name: "Add an entry" }).click();
  await entries.getByLabel("Title").fill("Sample role");
  await entries.getByLabel("Where").fill("Sample Works");
  await entries.getByLabel("From").fill("2020");
  await entries.getByLabel("To", { exact: true }).fill("present");
  await entries.getByLabel("Description").fill("Built sample things.");
  await entries.getByRole("button", { name: "Add a proof link" }).click();
  await entries.getByLabel("Words to show").fill("Proof");
  await entries.getByLabel("Link", { exact: true }).fill("https://proof.example/");
  await saved(page);

  await expect
    .poll(async () => (await sql`select long_bio, handles from profile`)[0])
    .toEqual({
      long_bio: "A longer story.\n\nAnd more.",
      handles: [{ label: "GitHub", url: "https://github.example/sample" }],
    });
  await expect
    .poll(async () => JSON.stringify((await sql`select body from profile`)[0]?.body))
    .toContain("Words for the About page.");
  await expect
    .poll(async () => [...(await sql`select label, url from contact_links`)])
    .toEqual([{ label: "Elsewhere", url: "https://elsewhere.example/sample" }]);
  await expect
    .poll(async () => [
      ...(await sql`select kind, title, organization, start_date, end_date, description, evidence
        from resume_entries`),
    ])
    .toEqual([
      {
        kind: "role",
        title: "Sample role",
        organization: "Sample Works",
        start_date: "2020",
        end_date: "present",
        description: "Built sample things.",
        evidence: [{ label: "Proof", href: "https://proof.example/" }],
      },
    ]);

  await page.reload();
  const again = await fold(page, "Résumé entries");
  await expect(again.getByLabel("Title")).toHaveValue("Sample role");
  page.once("dialog", (dialog) => void dialog.accept());
  await again.getByRole("button", { name: "Remove entry 1" }).click();
  await expect.poll(async () => (await sql`select id from resume_entries`).length).toBe(0);
});

test("a refused value says why beside the field and keeps what was typed", async ({
  page,
  problems,
}) => {
  await fill();
  await page.goto("/about");
  await email(page).fill("nobody");
  await expect(page.getByText("Write an email address like name@site.example.")).toBeVisible();
  await expect(email(page)).toHaveValue("nobody");

  const links = await fold(page, "Links");
  await links.getByRole("button", { name: "Add a link" }).click();
  await links.getByLabel("Words to show").fill("Plain");
  await links.getByLabel("Link", { exact: true }).fill("http://plain.example/");
  await expect(links.getByText("A link must start with https://.", { exact: true })).toBeVisible();
  await expect(links.getByLabel("Link", { exact: true })).toHaveValue("http://plain.example/");

  const entries = await fold(page, "Résumé entries");
  await entries.getByRole("button", { name: "Add an entry" }).click();
  await entries.getByLabel("From").fill("June");
  await expect(entries.getByText("Give this entry a title")).toBeVisible();
  await expect(entries.getByText("Write a year, a month or a day")).toBeVisible();

  await page.getByLabel("Name").fill("");
  await expect(page.getByText("Write your name, on one line")).toBeVisible();

  expect([...(await sql`select name, handles from profile`)]).toEqual([
    { name: "Sample Person", handles: [] },
  ]);
  expect(await sql`select id from contact_links`).toHaveLength(0);
  expect(await sql`select id from resume_entries`).toHaveLength(0);
  problems.length = 0;
  page.on("dialog", (dialog) => void dialog.accept());
});

test("two tabs that change one part are told, and nothing is lost", async ({
  page,
  context,
  problems,
}) => {
  await fill();
  await page.goto("/about");
  const other = await context.newPage();
  await other.goto("/about");
  await page.getByLabel("Name").fill("First Person");
  await saved(page);
  await other.getByLabel("Name").fill("Second Person");
  await expect(other.getByText("This was changed somewhere else")).toBeVisible({
    timeout: 15_000,
  });
  await expect(other.getByLabel("Name")).toHaveValue("Second Person");
  expect((await sql`select name from profile`)[0]?.name).toBe("First Person");
  await other.getByRole("button", { name: "Overwrite with mine" }).click();
  await expect
    .poll(async () => (await sql`select name from profile`)[0]?.name)
    .toBe("Second Person");
  const links = await fold(page, "Links");
  await links.getByRole("button", { name: "Add a link" }).click();
  await links.getByLabel("Words to show").fill("Kept");
  await links.getByLabel("Link", { exact: true }).fill("https://kept.example/");
  await saved(page);
  problems.length = 0;
});

test("leaving with unsaved words asks first", async ({ page }) => {
  await fill();
  await page.goto("/about");
  await page.getByLabel("Name").fill("Unsaved Person");
  const asked: string[] = [];
  page.once("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  await page.getByRole("link", { name: "Shelf", exact: true }).click();
  expect(asked).toEqual(["You have unsaved changes. Leave this page anyway?"]);
  await expect(page).toHaveURL(/\/about$/);
  await saved(page);
});

test("leaving with two unsaved parts asks once", async ({ page }) => {
  await fill();
  await page.goto("/about");
  let asked = 0;
  page.on("dialog", (dialog) => {
    asked += 1;
    void dialog.accept();
  });
  await page.getByLabel("Name").fill("Two Parts Person");
  await page.locator("summary", { hasText: "Longer introduction" }).click();
  await page.getByLabel("A few paragraphs about you").fill("Unsaved words.");
  await page.getByRole("link", { name: "Shelf", exact: true }).click();
  await expect(page).toHaveURL(/\/shelf$/);
  expect(asked).toBe(1);
});

test("the keyboard alone fills the card, adds a link and reaches the résumé", async ({ page }) => {
  await fill();
  await page.goto("/about");
  const chooser = page.waitForEvent("filechooser");
  await expect(page.getByLabel("Name")).toBeEnabled();
  await page.getByLabel("Name").focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("Keyboard Person");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("One line about you")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(email(page)).toBeFocused();
  await page.locator("summary", { hasText: "Links" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Add a link" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Move link 1 up" }).focus();
  await page.getByLabel("Words to show").focus();
  await page.keyboard.type("Site");
  await page.keyboard.press("Tab");
  await page.keyboard.type("https://site.example/");
  await saved(page);
  await expect
    .poll(async () => (await sql`select name from profile`)[0]?.name)
    .toBe("Keyboard Person");
  await page.getByRole("button", { name: "Upload PDF" }).focus();
  await page.keyboard.press("Enter");
  await (await chooser).setFiles({
    name: "keyboard.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await samplePdf(1)),
  });
  await placed(page);
});

test("upload, replace, choose, download and remove, with one file in use throughout", async ({
  page,
}) => {
  await fill();
  await page.goto("/about");
  await upload(page, "first.pdf", await samplePdf(1, "first"));
  await placed(page);
  await expect(card(page).locator(".adm-about-file")).toContainText("first.pdf");
  await expect(card(page).locator(".adm-about-file")).toContainText("1 page");
  await expect(card(page).getByRole("button", { name: "Replace PDF" })).toBeVisible();

  const link = card(page).getByRole("link", { name: "Download first.pdf" });
  const file = await page.request.get((await link.getAttribute("href")) as string);
  expect(file.status()).toBe(200);
  expect(file.headers()["content-type"]).toBe("application/pdf");
  expect(file.headers()["x-content-type-options"]).toBe("nosniff");
  expect((await file.body()).subarray(0, 5).toString()).toBe("%PDF-");
  const download = page.waitForEvent("download");
  await link.click();
  expect((await download).suggestedFilename()).toMatch(/^resume-\d+\.pdf$/);

  await upload(page, "second.pdf", await samplePdf(2, "second"));
  await placed(page);
  await expect(card(page).locator(".adm-about-file")).toContainText("2 pages");
  await card(page).locator("summary").click();
  await card(page).getByRole("button", { name: "Use this one, first.pdf" }).click();
  await expect(card(page).locator(".adm-about-file")).toContainText("first.pdf");
  expect((await sql`select count(*)::int as n from resume_pdfs where active`)[0]?.n).toBe(1);

  const [active] = await sql<{ id: string }[]>`select id::text as id from resume_pdfs where active`;
  const forged = await page.request.post("/resume/save", {
    headers: ORIGIN,
    form: { displayedTarget: "local", intent: "delete", id: String(active?.id) },
  });
  expect(forged.status()).toBe(422);
  expect(await forged.json()).toMatchObject({ ok: false });
  expect((await sql`select count(*)::int as n from resume_pdfs where active`)[0]?.n).toBe(1);

  page.once("dialog", (dialog) => void dialog.accept());
  await card(page).getByRole("button", { name: "Remove second.pdf" }).click();
  await expect(card(page).getByRole("status")).toHaveText("The file is removed.");
  expect((await sql`select count(*)::int as n from resume_pdfs`)[0]?.n).toBe(1);
  expect(
    (await sql`select count(*)::int as n from audit_events where action = 'resume.delete'`)[0]?.n,
  ).toBeGreaterThanOrEqual(1);
});

test("a corrupt or wrong file is refused in words and the file in use stays", async ({
  page,
  problems,
}) => {
  test.setTimeout(120_000);
  await fill();
  await page.goto("/about");
  await upload(page, "good.pdf", await samplePdf(1, "good"));
  await placed(page);
  const [before] = await sql`select sha256 from active_resume_pdf`;
  const refused = card(page).getByRole("alert");
  await upload(page, "corrupt.pdf", new TextEncoder().encode("%PDF-1.7\nnot really a pdf\n"));
  await expect(refused).toContainText("does not open");
  await upload(page, "page.pdf", new TextEncoder().encode("<html>a web page</html>"));
  await expect(refused).toContainText("not a PDF");
  const huge = new Uint8Array(6 * 1024 * 1024);
  huge.set(new TextEncoder().encode("%PDF-1.7\n"));
  await upload(page, "huge.pdf", huge);
  await expect(refused).toContainText("larger than");
  await upload(page, "enc.pdf", encryptedPdf());
  await expect(refused).toContainText("is encrypted; upload an unencrypted copy");
  for (const [name, bytes] of [
    ["dag.pdf", dagPdf(40)],
    ["shared.pdf", sharedSubtreePdf(30)],
    ["bomb.pdf", bombPdf(1500)],
  ] as const) {
    const started = Date.now();
    await upload(page, name, bytes);
    await expect(card(page).getByRole("button", { name: "Replace PDF" })).toBeEnabled({
      timeout: 30_000,
    });
    await expect(refused).toBeVisible();
    expect(Date.now() - started).toBeLessThan(25_000);
    expect((await page.request.get("/about")).status()).toBe(200);
  }
  expect((await sql`select count(*)::int as n from resume_pdfs`)[0]?.n).toBe(1);
  expect((await sql`select sha256 from active_resume_pdf`)[0]?.sha256).toBe(before?.sha256);
  problems.length = 0;
});

test("a large file passes and what is stored holds no hidden detail", async ({ page }) => {
  await fill();
  await page.goto("/about");
  await upload(page, "large.pdf", await largePdf(4));
  await placed(page);
  expect((await sql`select size_bytes from resume_pdfs`)[0]?.size_bytes).toBeGreaterThan(
    4 * 1024 * 1024,
  );
  await upload(page, "leaky.pdf", leakyPdf());
  await placed(page);
  const published = await sql<{ content: Uint8Array }[]>`select content from active_resume_pdf`;
  expect(published).toHaveLength(1);
  const raw = new TextDecoder("latin1").decode(published[0]?.content);
  for (const marker of LEAK_MARKERS) expect(raw).not.toContain(marker);
  expect(raw).not.toContain("/Info");
});

test("a stored file that never passed the check is flagged and cannot be chosen", async ({
  page,
}) => {
  await fill();
  await sql`insert into resume_pdfs (filename, content, approved_at, active, activated_at)
    values ('legacy.pdf', ${Buffer.from("%PDF-1.4\nnot parsed on load\n")}, now(), true, now())`;
  await page.goto("/about");
  await expect(card(page).getByRole("alert")).toContainText("did not pass the upload check");
});

test("stale, oversized, chunked and non form posts are refused, never a 500", async ({
  request,
}) => {
  const stale = await request.post("/resume/save", {
    headers: ORIGIN,
    multipart: {
      displayedTarget: "prod",
      intent: "upload",
      file: { name: "x.pdf", mimeType: "application/pdf", buffer: Buffer.from(await samplePdf(1)) },
    },
  });
  expect(stale.status()).toBe(409);
  const foreign = await request.post("/about/save", {
    headers: { Origin: "http://elsewhere.example" },
    data: {},
  });
  expect(foreign.status()).toBe(403);

  const send = (headers: Record<string, string>, body: Buffer, chunked: boolean) =>
    new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: 4100,
          path: "/resume/save",
          method: "POST",
          headers: {
            Host: "admin.localhost:4100",
            Origin: "http://admin.localhost:4100",
            Cookie: `admin_key=${ADMIN_KEY}`,
            ...headers,
          },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        },
      );
      req.on("error", reject);
      if (chunked) {
        req.write(body.subarray(0, 1024));
        req.write(body.subarray(1024, 2048));
        req.end();
      } else {
        req.end(body);
      }
    });
  const multipart = { "Content-Type": "multipart/form-data; boundary=----resume" };
  const big = Buffer.alloc(30 * 1024 * 1024, 0x61);
  const huge = Buffer.alloc(200 * 1024 * 1024, 0x61);
  const cases: [string, Record<string, string>, Buffer, boolean][] = [
    ["30 MB", { ...multipart, "Content-Length": String(big.length) }, big, false],
    ["200 MB", { ...multipart, "Content-Length": String(huge.length) }, huge, false],
    ["chunked", { ...multipart, "Transfer-Encoding": "chunked" }, Buffer.alloc(4096, 0x61), true],
    ["text", { "Content-Type": "text/plain", "Content-Length": "5" }, Buffer.from("hello"), false],
  ];
  for (const [label, headers, body, chunked] of cases) {
    expect(`${label}: ${await send(headers, body, chunked)}`).toBe(`${label}: 422`);
  }
  expect((await sql`select count(*)::int as n from resume_pdfs`)[0]?.n).toBe(0);
});

test("a database that fails gives one sentence and keeps what was typed", async ({
  page,
  problems,
}) => {
  const admin = process.env.DATABASE_URL_LOCAL ?? "";
  test.skip(admin === "", "DATABASE_URL_LOCAL is not set");
  const superuser = postgres(admin, { max: 1, onnotice: () => {} });
  try {
    await fill();
    await page.goto("/about");
    await superuser`alter table profile rename to profile_away`;
    try {
      await page.getByLabel("Name").fill("Typed While Broken");
      await expect(page.getByText("Something went wrong and this was not saved.")).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByLabel("Name")).toHaveValue("Typed While Broken");
    } finally {
      await superuser`alter table profile_away rename to profile`;
    }
    await page.getByRole("button", { name: "Try again" }).click();
    await saved(page);
    expect((await sql`select name from profile`)[0]?.name).toBe("Typed While Broken");
    await superuser`alter table resume_entries rename to resume_entries_away`;
    try {
      const answer = await page.goto("/about");
      expect(answer?.status()).toBe(200);
      await expect(page.getByRole("alert").filter({ hasText: "could not be read" })).toContainText(
        "Your details could not be read. Start the database with scripts/preview.sh",
      );
    } finally {
      await superuser`alter table resume_entries_away rename to resume_entries`;
    }
  } finally {
    await superuser.end({ timeout: 5 });
  }
  problems.length = 0;
});

test("the old addresses lead here and the menu has one entry", async ({ page }) => {
  for (const path of ["/profile", "/resume"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/about$/);
  }
  const menu = page.getByRole("navigation", { name: "Admin sections" });
  await expect(menu.getByRole("link", { name: "About you" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(menu.getByRole("link", { name: /^(Profile|Résumé)/ })).toHaveCount(0);
});

test("an edit waits, goes live, and the public data holds it", async ({ page }) => {
  test.setTimeout(90_000);
  await fill();
  await page.goto("/about");
  await page.getByLabel("Name").fill("Live Person");
  await email(page).fill("live@site.example");
  await upload(page, "live.pdf", await samplePdf(1, "live"));
  await placed(page);
  await saved(page);
  await expect(page.locator('.adm-actions a[href="/live"] b')).toBeVisible();
  await page.locator('.adm-actions a[href="/live"]').click();
  const drawer = page.locator("dialog.adm-drawer[open]");
  await expect(drawer.locator(".adm-boxed")).toBeVisible();
  const first = await drawer.getByText("This is the first time").isVisible();
  for (const row of await drawer.locator(".adm-boxed").locator("li").all()) {
    const text = await row.innerText();
    if (text.includes("About you") || (first && text.includes("Site settings"))) continue;
    await row.getByRole("checkbox").uncheck();
  }
  await drawer.getByRole("button", { name: "Make it live" }).click();
  await expect(drawer.getByText("live now.")).toBeVisible({ timeout: 30_000 });
  const live = await sql<{ kind: string; data: Record<string, unknown> }[]>`
    select kind, data from public_items where kind in ('profile', 'contact', 'resume_pdf')`;
  const of = (kind: string) => live.find((row) => row.kind === kind)?.data;
  expect(of("profile")?.name).toBe("Live Person");
  expect(of("contact")?.url).toBe("mailto:live@site.example");
  expect(of("resume_pdf")?.blob).toMatch(/^[0-9a-f]{64}$/);
});

test("fits and passes axe in both colours, and every target is at least 24 px", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await fill();
  await sql`update profile set handles = '[{"label":"GitHub","url":"https://github.example/s"}]'`;
  await sql`insert into contact_links (kind, label, url, public)
    values ('email', 'Email', 'mailto:hello@site.example', true),
      ('web', 'Elsewhere', 'https://elsewhere.example/', true)`;
  await sql`insert into resume_entries (kind, title, evidence)
    values ('role', 'Sample role', '[{"label":"Proof","href":"https://proof.example/"}]')`;
  await page.goto("/about");
  await upload(page, "first.pdf", await samplePdf(1, "first"));
  await placed(page);
  await upload(page, "second.pdf", await samplePdf(1, "second"));
  await placed(page);
  for (const [width, colorScheme] of [
    [1440, "dark"],
    [1440, "light"],
    [390, "dark"],
    [320, "light"],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.reload();
    for (const summary of await page.locator("main summary").all()) await summary.click();
    await expect(page.getByRole("textbox", { name: "About page text" })).toBeVisible();
    expect(
      await page.evaluate(() => {
        const root = document.documentElement;
        return root.scrollWidth - root.clientWidth;
      }),
      `overflow at ${width}`,
    ).toBeLessThanOrEqual(0);
    const small = await page
      .locator("main")
      .locator("button, a[href], input:not([type=file]), select, textarea, summary")
      .evaluateAll((all) =>
        all
          .filter((el) => el.getClientRects().length > 0)
          .map((el) => ({ box: el.getBoundingClientRect(), name: el.outerHTML.slice(0, 90) }))
          .filter(({ box }) => box.width < 24 || box.height < 24)
          .map(({ name }) => name),
      );
    expect(small, `small targets at ${width}`).toEqual([]);
    const found = await new AxeBuilder({ page }).analyze();
    expect(
      found.violations.map((each) => `${each.id} ${each.nodes[0]?.failureSummary}`),
      `axe at ${width} ${colorScheme}`,
    ).toEqual([]);
  }
});
