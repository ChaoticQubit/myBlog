import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type ActiveRow = { readonly sha256: string; readonly content: Uint8Array };
export type Outcome = "copied" | "absent" | "skipped";

type Options = {
  readonly outFile: string;
  readonly env: Record<string, string | undefined>;
  readonly readActive: () => Promise<readonly ActiveRow[]>;
  readonly declaredSha256?: string | undefined;
};

/**
 * Copies the one active résumé PDF to the static output as it is at build time.
 * A stale copy and a stale temp file are always removed first, so a withdrawn or absent
 * version never stays public. Only a build with no database configured, outside production,
 * skips the copy; any reader error fails the build.
 * The bytes must hash to the digest the database view reports and start with %PDF-, and
 * when content/resume.yaml declares a digest it must equal the active row's.
 */
export async function publishActivePdf(options: Options): Promise<Outcome> {
  rmSync(options.outFile, { force: true });
  rmSync(`${options.outFile}.tmp`, { force: true });
  const url = options.env.DATABASE_URL_WEB_READER ?? "";
  if (url === "") {
    if (options.env.VERCEL_ENV === "production") {
      throw new Error("DATABASE_URL_WEB_READER is not set in a production build");
    }
    return "skipped";
  }
  const rows = await options.readActive();
  assert(rows.length <= 1, "the database shows more than one active résumé");
  const row = rows[0];
  const declared = options.declaredSha256;
  if (declared !== undefined && declared !== row?.sha256) {
    throw new Error(
      `content/resume.yaml declares digest ${declared.slice(0, 12)} but the active résumé is ${row ? row.sha256.slice(0, 12) : "absent"}`,
    );
  }
  if (row === undefined) return "absent";
  const bytes = new Uint8Array(row.content);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== row.sha256) throw new Error("the résumé bytes do not match the stored digest");
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") {
    throw new Error("the active résumé does not start with %PDF-");
  }
  mkdirSync(dirname(options.outFile), { recursive: true });
  const temp = `${options.outFile}.tmp`;
  try {
    writeFileSync(temp, bytes);
    renameSync(temp, options.outFile);
  } finally {
    rmSync(temp, { force: true });
  }
  return "copied";
}

if (import.meta.main) {
  const { closeAll, connect } = await import("@myblog/db/client");
  const outFile = join(process.cwd(), "public", "resume.pdf");
  const url = process.env.DATABASE_URL_WEB_READER ?? "";
  const { loadResume } = await import("@myblog/content/resume");
  const resume = loadResume({ root: join(process.cwd(), "..", ".."), env: process.env });
  const outcome = await publishActivePdf({
    outFile,
    env: process.env,
    declaredSha256: resume?.pdf?.sha256,
    readActive: async () => {
      const { sql } = connect("web_reader", process.env);
      const rows = await sql<{ sha256: string; content: Uint8Array }[]>`
        select sha256, content from active_resume_pdf`;
      return rows;
    },
  });
  if (url !== "") await closeAll();
  console.log(`resume-pdf: ${outcome}`);
}
