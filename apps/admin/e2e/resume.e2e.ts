import { writeFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import postgres from "postgres";
import { samplePdf } from "../../../fixtures/resume-pdf.ts";
import { TARGET_FILE } from "../playwright.config.ts";

const url = process.env.DATABASE_URL_OWNER_ADMIN ?? "";
const sql = postgres(url, { max: 1, onnotice: () => {} });

test.beforeAll(() => {
  if (!/^postgres:\/\/owner_admin:[^@]*@(127\.0\.0\.1|localhost|db):/.test(url)) {
    throw new Error("the résumé e2e only runs against a local owner_admin database");
  }
});

test.beforeEach(async () => {
  try {
    await sql`select 1`;
  } catch (error) {
    if (process.env.REQUIRE_DB === "1") throw error;
    test.skip(true, `database is not reachable: ${(error as Error).message}`);
  }
  writeFileSync(TARGET_FILE, "local\n");
  await sql`delete from resume_pdfs`;
});

test.afterAll(async () => {
  await sql`delete from resume_pdfs`.catch(() => undefined);
  await sql.end({ timeout: 5 });
});

async function upload(page: Page, name: string, bytes: Uint8Array) {
  await page.goto("/resume");
  await page.locator('input[type="file"]').setInputFiles({
    name,
    mimeType: "application/pdf",
    buffer: Buffer.from(bytes),
  });
  await page.getByRole("button", { name: "Upload" }).click();
}

test("upload, activate, mismatch flag, roll back, and one active row throughout", async ({
  page,
}) => {
  await page.goto("/resume");
  await expect(page.getByText("No version uploaded")).toBeVisible();

  await upload(page, "first.pdf", await samplePdf(1, "first"));
  await expect(page.getByTestId("resume-notice")).toContainText("Uploaded");
  await expect(page.getByRole("row", { name: /first\.pdf/ })).toContainText("Not activated");

  await page.getByRole("button", { name: "Activate" }).click();
  await expect(page.getByTestId("resume-notice")).toContainText("Activated");
  await expect(page.getByRole("row", { name: /first\.pdf/ })).toContainText("Active");
  await expect(page.getByTestId("resume-mismatch")).toContainText("declares no pdf block");
  const [row] = await sql<{ sha256: string }[]>`select sha256 from resume_pdfs where active`;
  await expect(page.getByTestId("resume-pair-block")).toContainText(`sha256: ${row?.sha256}`);

  const href = await page.getByRole("link", { name: "Preview" }).getAttribute("href");
  const preview = await page.request.get(href as string);
  expect(preview.status()).toBe(200);
  expect(preview.headers()["content-type"]).toBe("application/pdf");
  expect((await preview.body()).subarray(0, 5).toString()).toBe("%PDF-");

  await upload(page, "second.pdf", await samplePdf(2, "second"));
  await page
    .getByRole("row", { name: /second\.pdf/ })
    .getByRole("button", { name: "Activate" })
    .click();
  await expect(page.locator('tr[data-active="true"]')).toHaveCount(1);
  await expect(page.getByRole("row", { name: /second\.pdf/ })).toContainText("Active");

  await page.getByRole("button", { name: "Roll back to this" }).click();
  await expect(page.locator('tr[data-active="true"]')).toHaveCount(1);
  await expect(page.getByRole("row", { name: /first\.pdf/ })).toContainText("Active");
  expect((await sql`select count(*)::int as n from resume_pdfs where active`)[0]?.n).toBe(1);
});

test("a corrupt or non PDF replacement is rejected and the public PDF is unchanged", async ({
  page,
}) => {
  await upload(page, "good.pdf", await samplePdf(1, "good"));
  await page.getByRole("button", { name: "Activate" }).click();
  await expect(page.getByTestId("resume-notice")).toContainText("Activated");
  const [before] = await sql`select sha256 from active_resume_pdf`;
  expect(before?.sha256).toBeTruthy();

  await upload(
    page,
    "corrupt.pdf",
    new TextEncoder().encode("%PDF-1.7\nnot really a pdf at all\n"),
  );
  await expect(page.getByTestId("resume-notice")).toContainText("Rejected");
  await expect(page.getByTestId("resume-notice")).toContainText("does not open");

  await upload(page, "page.pdf", new TextEncoder().encode("<html>a web page</html>"));
  await expect(page.getByTestId("resume-notice")).toContainText("missing %PDF- header");

  await expect(page.getByRole("row", { name: /corrupt\.pdf|page\.pdf/ })).toHaveCount(0);
  expect((await sql`select count(*)::int as n from resume_pdfs`)[0]?.n).toBe(1);
  expect((await sql`select sha256 from active_resume_pdf`)[0]?.sha256).toBe(before?.sha256);
});

test("a write with a stale displayed target is refused with 409 and changes nothing", async ({
  request,
}) => {
  const res = await request.post("/resume/save", {
    headers: { Origin: "http://127.0.0.1:4100" },
    multipart: {
      displayedTarget: "prod",
      intent: "upload",
      file: { name: "x.pdf", mimeType: "application/pdf", buffer: Buffer.from(await samplePdf(1)) },
    },
  });
  expect(res.status()).toBe(409);
  expect((await sql`select count(*)::int as n from resume_pdfs`)[0]?.n).toBe(0);
});

test("a multi megabyte PDF passes the proxy and a file over the cap is refused", async ({
  page,
}) => {
  const doc = await samplePdf(1, "big");
  const padded = new Uint8Array(doc.length + 4 * 1024 * 1024);
  padded.set(doc);
  await upload(page, "padded.pdf", padded);
  await expect(page.getByTestId("resume-notice")).toContainText("Uploaded");
  const huge = new Uint8Array(6 * 1024 * 1024);
  huge.set(new TextEncoder().encode("%PDF-1.7\n"));
  await upload(page, "huge.pdf", huge);
  await expect(page.getByTestId("resume-notice")).toContainText("larger than");
});
