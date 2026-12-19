import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { type Connection, closeAll, connect, type Env } from "@myblog/db/client";
import postgres from "postgres";
import { encryptedPdf, LEAK_MARKERS, leakyPdf } from "../../../fixtures/resume-adversarial.ts";
import { samplePdf } from "../../../fixtures/resume-pdf.ts";
import { migrate, realRun } from "../../../scripts/db.ts";
import {
  activateVersion,
  activeSummary,
  deleteVersion,
  listVersions,
  uploadVersion,
} from "./resume-store.ts";

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const passwords = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};
const required = process.env.REQUIRE_DB === "1";

async function reachable(): Promise<string> {
  if (adminUrl === "") return "DATABASE_URL_LOCAL is not set";
  if (Object.values(passwords).some((v) => v === "")) return "a role password is not set";
  const probe = postgres(adminUrl, { max: 1, connect_timeout: 3, onnotice: () => {} });
  try {
    await probe`select 1`;
    return "";
  } catch (error) {
    return `database is not reachable: ${(error as Error).message}`;
  } finally {
    await probe.end({ timeout: 1 });
  }
}

const skipReason = await reachable();
if (skipReason !== "" && required) throw new Error(`resume-store.db.test.ts: ${skipReason}`);

const scratch = `resume_${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dir, "../../..");

function urlFor(user: string, password: string, database: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

let maintenance: postgres.Sql;
let admin: Connection;
let web: Connection;

const publicShas = async () =>
  (await web.sql`select sha256 from active_resume_pdf`).map((r) => r.sha256 as string);
const activeCount = async () =>
  Number((await admin.sql`select count(*)::int as n from resume_pdfs where active`)[0]?.n);

describe.skipIf(skipReason !== "")("résumé versions against the live database", () => {
  beforeAll(async () => {
    maintenance = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await maintenance.unsafe(`create database ${scratch}`);
    const base = new URL(adminUrl);
    const scratchAdmin = urlFor(
      decodeURIComponent(base.username),
      decodeURIComponent(base.password),
      scratch,
    );
    migrate(
      {
        run: realRun,
        env: {
          DATABASE_URL_LOCAL: scratchAdmin,
          WEB_READER_PASSWORD: passwords.web_reader,
          INDEXER_PASSWORD: passwords.indexer,
          OWNER_ADMIN_PASSWORD: passwords.owner_admin,
        },
        dotenv: () => ({}),
        now: () => new Date(),
        root,
        log: () => {},
      },
      "local",
      "packages/db/migrations",
    );
    const env: Env = {
      DATABASE_URL_WEB_READER: urlFor("web_reader", passwords.web_reader, scratch),
      DATABASE_URL_OWNER_ADMIN: urlFor("owner_admin", passwords.owner_admin, scratch),
    };
    web = connect("web_reader", env);
    admin = connect("owner_admin", env);
  }, 120_000);

  afterAll(async () => {
    await closeAll();
    await maintenance?.unsafe(`drop database if exists ${scratch} with (force)`);
    await maintenance?.end({ timeout: 5 });
  });

  test("an uploaded version is stored inactive and unapproved, and nothing is public yet", async () => {
    const result = await uploadVersion(
      admin.sql,
      "../../etc/Sample Person.pdf",
      await samplePdf(2),
    );
    expect(result).toMatchObject({ ok: true, pages: 2 });
    const [version] = await listVersions(admin.sql);
    expect(version).toMatchObject({
      filename: "Sample-Person.pdf",
      active: false,
      pages: 2,
      sanitized: true,
    });
    expect(await publicShas()).toEqual([]);
    expect(await activeSummary(admin.sql)).toBeUndefined();
  });

  test("the stored row holds only the sanitized bytes and its digest is of those bytes", async () => {
    const result = await uploadVersion(admin.sql, "leaky.pdf", leakyPdf());
    if (!result.ok) throw new Error(result.reason);
    const [row] = await admin.sql<{ content: Uint8Array; sha256: string; pages: number }[]>`
      select content, sha256, pages from resume_pdfs where id = ${result.id}`;
    const raw = new TextDecoder("latin1").decode(row?.content);
    for (const marker of LEAK_MARKERS) expect(raw).not.toContain(marker);
    expect(row?.sha256).toBe(
      new Bun.CryptoHasher("sha256").update(row?.content ?? "").digest("hex"),
    );
    expect(row?.pages).toBe(1);
    expect(await deleteVersion(admin.sql, result.id)).toBe("deleted");
  });

  test("an encrypted upload stores nothing", async () => {
    const before = (await listVersions(admin.sql)).length;
    expect(await uploadVersion(admin.sql, "enc.pdf", encryptedPdf())).toEqual({
      ok: false,
      reason: "the PDF is encrypted; upload an unencrypted copy",
    });
    expect((await listVersions(admin.sql)).length).toBe(before);
  });

  test("a corrupt replacement is rejected, stores nothing and leaves the public file alone", async () => {
    const first = await uploadVersion(admin.sql, "a.pdf", await samplePdf(1, "first"));
    if (!first.ok) throw new Error("setup upload failed");
    expect(await activateVersion(admin.sql, first.id)).toBe("activated");
    const before = await publicShas();
    expect(before).toHaveLength(1);
    const rowsBefore = (await listVersions(admin.sql)).length;
    const corrupt = new TextEncoder().encode("%PDF-1.7\nthis is garbage after a valid header\n");
    expect(await uploadVersion(admin.sql, "bad.pdf", corrupt)).toEqual({
      ok: false,
      reason: "the PDF does not open",
    });
    expect((await listVersions(admin.sql)).length).toBe(rowsBefore);
    expect(await publicShas()).toEqual(before);
  });

  test("activating and rolling back keep exactly one active row, and the view follows", async () => {
    const [a, b] = [await samplePdf(1, "alpha"), await samplePdf(1, "bravo")];
    const ra = await uploadVersion(admin.sql, "alpha.pdf", a);
    const rb = await uploadVersion(admin.sql, "bravo.pdf", b);
    if (!ra.ok || !rb.ok) throw new Error("setup upload failed");
    expect(await activateVersion(admin.sql, ra.id)).toBe("activated");
    const shaA = (await publicShas())[0];
    expect(await activateVersion(admin.sql, rb.id)).toBe("activated");
    const shaB = (await publicShas())[0];
    expect(shaB).not.toBe(shaA);
    expect(await activeCount()).toBe(1);
    expect(await activateVersion(admin.sql, ra.id)).toBe("activated");
    expect(await publicShas()).toEqual([shaA as string]);
    expect(await activeCount()).toBe(1);
    expect((await activeSummary(admin.sql))?.sha256).toBe(shaA as string);
  });

  test("a row with no stored check is listed with no page count, is never all clear and is never activated", async () => {
    await admin.sql`insert into resume_pdfs (filename, content) values ('rotten.pdf', ${Buffer.from("%PDF-1.4\nrotten rotten rotten\n")})`;
    const rows = await admin.sql`select id from resume_pdfs where filename = 'rotten.pdf'`;
    const before = await publicShas();
    expect(await activateVersion(admin.sql, Number(rows[0]?.id))).toBe("unreadable");
    expect(await publicShas()).toEqual(before);
    expect(await activeCount()).toBe(1);
    const listed = (await listVersions(admin.sql)).find((v) => v.filename === "rotten.pdf");
    expect(listed).toMatchObject({ pages: null, sanitized: false });
  });

  test("deleting an inactive version removes it and writes one audit event", async () => {
    const made = await uploadVersion(admin.sql, "doomed.pdf", await samplePdf(1, "doomed"));
    if (!made.ok) throw new Error("setup upload failed");
    expect(await deleteVersion(admin.sql, made.id)).toBe("deleted");
    expect((await listVersions(admin.sql)).some((v) => v.id === made.id)).toBe(false);
    const events = await admin.sql`
      select detail from audit_events where action = 'resume.delete' and subject_id = ${String(made.id)}`;
    expect(events).toHaveLength(1);
    expect(events[0]?.detail).toMatchObject({ filename: "doomed.pdf" });
  });

  test("the active version cannot be deleted and an unknown id changes nothing", async () => {
    const before = await publicShas();
    const active = (await listVersions(admin.sql)).find((v) => v.active);
    expect(active).toBeDefined();
    expect(await deleteVersion(admin.sql, active?.id ?? 0)).toBe("active");
    expect(await deleteVersion(admin.sql, 999_999)).toBe("missing");
    expect(await publicShas()).toEqual(before);
    const events =
      await admin.sql`select 1 from audit_events where subject_id = ${String(active?.id)}`;
    expect(events).toHaveLength(0);
  });

  test("an unknown id changes nothing", async () => {
    const before = await publicShas();
    expect(await activateVersion(admin.sql, 999_999)).toBe("missing");
    expect(await publicShas()).toEqual(before);
  });

  test("two simultaneous activations end with exactly one active row", async () => {
    const ids = (await listVersions(admin.sql)).filter((v) => v.pages !== null).map((v) => v.id);
    expect(ids.length).toBeGreaterThanOrEqual(2);
    const [x, y] = ids as [number, number];
    const results = await Promise.all([
      activateVersion(admin.sql, x),
      activateVersion(admin.sql, y),
    ]);
    expect(results).toEqual(["activated", "activated"]);
    expect(await activeCount()).toBe(1);
    expect((await publicShas()).length).toBe(1);
  });
});
