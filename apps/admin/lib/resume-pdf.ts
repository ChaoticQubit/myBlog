import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";

export const MAX_PDF_BYTES = 5 * 1024 * 1024;
export const MAX_PAGES = 200;
const MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];

export type Inspection =
  | { readonly ok: true; readonly pages: number; readonly size: number; readonly sha256: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Decides whether bytes may be stored as a résumé version: the size cap, the %PDF- header,
 * and a real parse that must find at least one page. Nothing is stored when it says no.
 */
export async function inspectPdf(bytes: Uint8Array): Promise<Inspection> {
  if (bytes.length > MAX_PDF_BYTES) {
    return { ok: false, reason: `the file is larger than ${MAX_PDF_BYTES} bytes` };
  }
  if (bytes.length < MAGIC.length || MAGIC.some((byte, i) => bytes[i] !== byte)) {
    return { ok: false, reason: "the file is not a PDF (missing %PDF- header)" };
  }
  let pages: number;
  try {
    pages = (await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount();
  } catch {
    return { ok: false, reason: "the PDF does not open" };
  }
  if (pages < 1 || pages > MAX_PAGES) {
    return { ok: false, reason: `the PDF must have 1 to ${MAX_PAGES} pages, not ${pages}` };
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  assert(/^[0-9a-f]{64}$/.test(sha256), "sha256 digest is not 64 hex characters");
  return { ok: true, pages, size: bytes.length, sha256 };
}

export type Summary = { readonly sha256: string; readonly pages: number };

/**
 * Lists how content/resume.yaml and the active PDF disagree. An empty list means they are
 * paired. The structured page and the download must describe the same revision.
 */
export function compareResume(
  declared: Summary | undefined,
  active: Summary | undefined,
): string[] {
  if (declared === undefined && active === undefined) return [];
  if (active === undefined) return ["content/resume.yaml declares a PDF but none is active"];
  if (declared === undefined) {
    return ["content/resume.yaml declares no pdf block, so the active PDF is unpaired"];
  }
  const problems: string[] = [];
  if (declared.sha256 !== active.sha256) {
    problems.push(
      `the declared digest ${declared.sha256.slice(0, 12)} differs from the active digest ${active.sha256.slice(0, 12)}`,
    );
  }
  if (declared.pages !== active.pages) {
    problems.push(`the declared ${declared.pages} pages differ from the active ${active.pages}`);
  }
  return problems;
}
