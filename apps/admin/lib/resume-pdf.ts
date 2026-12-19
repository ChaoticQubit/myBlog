import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFStream } from "pdf-lib";
import {
  ENCRYPTED_REASON,
  MAX_PAGES,
  MAX_PDF_BYTES,
  precheckPdf,
  type Sanitized,
  TOO_COMPLEX,
} from "./resume-check.ts";

const PAGE_KEYS = new Set([
  "Type",
  "Parent",
  "Contents",
  "Resources",
  "MediaBox",
  "CropBox",
  "BleedBox",
  "TrimBox",
  "ArtBox",
  "Rotate",
  "UserUnit",
  "Group",
]);
const LEAK_KEYS = [
  "Metadata",
  "PieceInfo",
  "AA",
  "OpenAction",
  "AF",
  "Names",
  "Dests",
  "Threads",
  "Annots",
  "Info",
  "JS",
  "EF",
].map((key) => PDFName.of(key));

function dictOf(value: unknown): PDFDict | undefined {
  if (value instanceof PDFStream) return value.dict;
  return value instanceof PDFDict ? value : undefined;
}

function children(value: unknown): unknown[] {
  if (value instanceof PDFArray) return value.asArray();
  const dict = dictOf(value);
  return dict ? dict.values() : [];
}

function reachable(doc: PDFDocument): Set<PDFRef> {
  const seen = new Set<PDFRef>();
  const stack: unknown[] = [doc.context.trailerInfo.Root];
  while (stack.length > 0) {
    const item = stack.pop();
    if (item instanceof PDFRef) {
      if (seen.has(item)) continue;
      seen.add(item);
      stack.push(doc.context.lookup(item));
    } else {
      stack.push(...children(item));
    }
  }
  return seen;
}

function scrub(doc: PDFDocument): void {
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    const dict = dictOf(object);
    if (dict) for (const key of LEAK_KEYS) dict.delete(key);
  }
  const live = reachable(doc);
  for (const [ref] of doc.context.enumerateIndirectObjects()) {
    if (!live.has(ref)) doc.context.delete(ref);
  }
  delete doc.context.trailerInfo.Info;
}

/**
 * Trips unless the document holds no Info dictionary and no leftover keys, and its catalog
 * names only the page tree. It runs on every sanitized document before it is saved.
 */
export function assertClean(doc: PDFDocument): void {
  assert(
    doc.context.trailerInfo.Info === undefined,
    "the sanitized PDF still has an Info dictionary",
  );
  for (const key of doc.catalog.keys()) {
    assert(
      key.asString() === "/Type" || key.asString() === "/Pages",
      `the sanitized catalog still has ${key.asString()}`,
    );
  }
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    const dict = dictOf(object);
    if (!dict) continue;
    for (const key of LEAK_KEYS) {
      assert(!dict.has(key), `the sanitized PDF still has ${key.asString()}`);
    }
  }
}

/**
 * Rewrites a PDF into a fresh document that holds only the pages: no Info values, XMP,
 * open action, script, attachment, annotation or earlier revision survives, and the output
 * is saved without object streams so it can be audited. The digest is of the new bytes.
 * Run it in a child process; a hostile page tree can take unbounded time and memory.
 */
export async function sanitizePdf(bytes: Uint8Array): Promise<Sanitized> {
  const early = precheckPdf(bytes);
  if (early !== undefined) return { ok: false, reason: early };
  let source: PDFDocument;
  try {
    source = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  } catch (error) {
    if (error instanceof Error && error.message.includes("is encrypted"))
      return { ok: false, reason: ENCRYPTED_REASON };
    const message = error instanceof Error ? error.message : "";
    if (error instanceof RangeError || message.startsWith("Trying to parse invalid object")) {
      return { ok: false, reason: TOO_COMPLEX };
    }
    return { ok: false, reason: "the PDF does not open" };
  }
  const catalog = source.catalog as PDFDict | undefined;
  if (!(catalog?.lookup(PDFName.of("Pages")) instanceof PDFDict)) {
    return { ok: false, reason: "the PDF does not open" };
  }
  let pages: number;
  try {
    pages = source.getPageCount();
  } catch {
    return { ok: false, reason: TOO_COMPLEX };
  }
  if (pages < 1 || pages > MAX_PAGES) {
    return { ok: false, reason: `the PDF must have 1 to ${MAX_PAGES} pages, not ${pages}` };
  }
  for (const page of source.getPages()) {
    for (const key of page.node.keys()) {
      if (!PAGE_KEYS.has(key.decodeText())) page.node.delete(key);
    }
  }
  const target = await PDFDocument.create({ updateMetadata: false });
  for (const page of await target.copyPages(source, [...Array(pages).keys()])) target.addPage(page);
  scrub(target);
  assertClean(target);
  const pdf = await target.save({ useObjectStreams: false });
  if (pdf.length > MAX_PDF_BYTES) {
    return { ok: false, reason: `the file is larger than ${MAX_PDF_BYTES} bytes` };
  }
  const sha256 = createHash("sha256").update(pdf).digest("hex");
  return { ok: true, pages, size: pdf.length, sha256, pdf };
}
