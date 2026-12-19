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
};

/**
 * Copies the one active résumé PDF to the static output as it is at build time.
 * A stale copy is always removed first, so a withdrawn or absent version never stays public.
 * Outside production, an unset or unreachable database skips the copy; production and
 * REQUIRE_DB=1 fail the build instead.
 * The bytes must hash to the digest the database view reports and start with %PDF-.
 */
export async function publishActivePdf(options: Options): Promise<Outcome> {
  rmSync(options.outFile, { force: true });
  const url = options.env.DATABASE_URL_WEB_READER ?? "";
  if (url === "") {
    if (options.env.VERCEL_ENV === "production") {
      throw new Error("DATABASE_URL_WEB_READER is not set in a production build");
    }
    return "skipped";
  }
  let rows: readonly ActiveRow[];
  try {
    rows = await options.readActive();
  } catch (error) {
    if (options.env.VERCEL_ENV === "production" || options.env.REQUIRE_DB === "1") throw error;
    console.warn(`resume-pdf: skipped, the database is not reachable: ${(error as Error).message}`);
    return "skipped";
  }
  assert(rows.length <= 1, "the database shows more than one active résumé");
  const row = rows[0];
  if (row === undefined) return "absent";
  const bytes = new Uint8Array(row.content);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== row.sha256) throw new Error("the résumé bytes do not match the stored digest");
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") {
    throw new Error("the active résumé does not start with %PDF-");
  }
  mkdirSync(dirname(options.outFile), { recursive: true });
  const temp = `${options.outFile}.tmp`;
  writeFileSync(temp, bytes);
  renameSync(temp, options.outFile);
  return "copied";
}

if (import.meta.main) {
  const { closeAll, connect } = await import("@myblog/db/client");
  const outFile = join(process.cwd(), "public", "resume.pdf");
  const url = process.env.DATABASE_URL_WEB_READER ?? "";
  const outcome = await publishActivePdf({
    outFile,
    env: process.env,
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
