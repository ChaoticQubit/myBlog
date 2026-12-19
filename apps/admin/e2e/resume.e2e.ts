import { writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { expect, type Page, test } from "@playwright/test";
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

test("a 4 MiB incompressible PDF is sanitized and stored whole", async ({ page }) => {
  await upload(page, "large.pdf", await largePdf(4));
  await expect(page.getByTestId("resume-notice")).toContainText("Uploaded");
  const [row] = await sql<{ size_bytes: number }[]>`select size_bytes from resume_pdfs`;
  expect(row?.size_bytes).toBeGreaterThan(4 * 1024 * 1024);
});

test("a write with a stale displayed target is refused with 409 and changes nothing", async ({
  request,
}) => {
  const res = await request.post("/resume/save", {
    headers: { Origin: "http://admin.localhost:4100" },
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

test("an upload is sanitized: the stored row and the public view hold no marker", async ({
  page,
}) => {
  await upload(page, "leaky.pdf", leakyPdf());
  await expect(page.getByTestId("resume-notice")).toContainText("Uploaded");
  await expect(page.getByRole("row", { name: /leaky\.pdf/ })).toContainText("Metadata removed");
  await page.getByRole("button", { name: "Activate" }).click();
  await expect(page.getByTestId("resume-notice")).toContainText("Activated");
  const stored = await sql<{ content: Uint8Array }[]>`select content from resume_pdfs`;
  const published = await sql<{ content: Uint8Array }[]>`select content from active_resume_pdf`;
  for (const row of [...stored, ...published]) {
    const raw = new TextDecoder("latin1").decode(row.content);
    for (const marker of LEAK_MARKERS) expect(raw).not.toContain(marker);
    expect(raw).not.toContain("/Info");
  }
  expect(published).toHaveLength(1);
});

test("encrypted, page tree DAG, shared subtree and bomb files are refused and the admin keeps answering", async ({
  page,
}) => {
  await upload(page, "enc.pdf", encryptedPdf());
  await expect(page.getByTestId("resume-notice")).toContainText(
    "the PDF is encrypted; upload an unencrypted copy",
  );
  for (const [name, bytes] of [
    ["dag.pdf", dagPdf(40)],
    ["shared.pdf", sharedSubtreePdf(30)],
    ["bomb.pdf", bombPdf(1500)],
  ] as const) {
    const started = Date.now();
    await upload(page, name, bytes);
    await expect(page.getByTestId("resume-notice")).toContainText("Rejected", { timeout: 30_000 });
    expect(Date.now() - started).toBeLessThan(25_000);
    expect((await page.request.get("/resume")).status()).toBe(200);
  }
  expect((await sql`select count(*)::int as n from resume_pdfs`)[0]?.n).toBe(0);
});

test("a row with no stored check shows an alert and a page load never parses the PDF", async ({
  page,
}) => {
  await sql`insert into resume_pdfs (filename, content, approved_at, active, activated_at)
    values ('legacy.pdf', ${Buffer.from("%PDF-1.4\nnot parsed on load\n")}, now(), true, now())`;
  await page.goto("/resume");
  await expect(page.getByTestId("resume-mismatch")).toContainText("did not pass the upload check");
  await expect(page.getByTestId("resume-unchecked")).toBeVisible();
});

test("delete removes an inactive version with an audit event, and the active one has no delete", async ({
  page,
}) => {
  await upload(page, "keep.pdf", await samplePdf(1, "keep"));
  await page.getByRole("button", { name: "Activate" }).click();
  await upload(page, "doomed.pdf", await samplePdf(1, "doomed"));
  await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(1);
  await page
    .getByRole("row", { name: /doomed\.pdf/ })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(page.getByTestId("resume-notice")).toContainText("Deleted");
  await expect(page.getByRole("row", { name: /doomed\.pdf/ })).toHaveCount(0);
  expect(
    (await sql`select count(*)::int as n from audit_events where action = 'resume.delete'`)[0]?.n,
  ).toBeGreaterThanOrEqual(1);
  const [active] = await sql<{ id: string }[]>`select id from resume_pdfs where active`;
  const forged = await page.request.post("/resume/save", {
    headers: { Origin: "http://admin.localhost:4100" },
    form: { displayedTarget: "local", intent: "delete", id: String(active?.id) },
    maxRedirects: 0,
  });
  expect(forged.status()).toBe(303);
  expect(forged.headers().location).toContain("status=active");
  expect((await sql`select count(*)::int as n from resume_pdfs where active`)[0]?.n).toBe(1);
});

test("oversized, chunked and non-multipart posts get the rejection notice, never a 500", async () => {
  const send = (headers: Record<string, string>, body: Buffer | undefined, chunked: boolean) =>
    new Promise<{ status: number; location: string }>((resolve, reject) => {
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
          res.on("end", () =>
            resolve({ status: res.statusCode ?? 0, location: String(res.headers.location ?? "") }),
          );
        },
      );
      req.on("error", reject);
      if (chunked && body) {
        req.write(body.subarray(0, 1024));
        req.write(body.subarray(1024, 2048));
        req.end();
      } else {
        req.end(body);
      }
    });
  const boundary = "----resume";
  const multipart = { "Content-Type": `multipart/form-data; boundary=${boundary}` };
  const big = Buffer.alloc(30 * 1024 * 1024, 0x61);
  const huge = Buffer.alloc(200 * 1024 * 1024, 0x61);
  const cases: [string, Record<string, string>, Buffer | undefined, boolean][] = [
    ["30 MB", { ...multipart, "Content-Length": String(big.length) }, big, false],
    ["200 MB", { ...multipart, "Content-Length": String(huge.length) }, huge, false],
    ["chunked", { ...multipart, "Transfer-Encoding": "chunked" }, Buffer.alloc(4096, 0x61), true],
    [
      "text/plain",
      { "Content-Type": "text/plain", "Content-Length": "5" },
      Buffer.from("hello"),
      false,
    ],
  ];
  for (const [label, headers, body, chunked] of cases) {
    const reply = await send(headers, body, chunked).catch((error: Error) => ({
      status: 0,
      location: error.message,
    }));
    expect(`${label}: ${reply.status}`).toBe(`${label}: 303`);
    expect(reply.location).toContain("status=rejected");
  }
});
