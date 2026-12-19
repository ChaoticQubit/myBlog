import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFStream,
  PDFString,
} from "pdf-lib";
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

export const MAX_URI_BYTES = 2048;

export type KeptLink = { readonly rect: readonly number[]; readonly uri: string };

/**
 * True for a URI that is safe to keep in a link: printable ASCII only, at most MAX_URI_BYTES,
 * scheme exactly https in any letter case, a host, and no user name or password.
 */
export function isSafeUri(uri: string): boolean {
  if (uri.length === 0 || uri.length > MAX_URI_BYTES) return false;
  if (!/^[\x21-\x7e]+$/.test(uri) || uri.includes("\\")) return false;
  if (!/^https:/i.test(uri)) return false;
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.hostname !== "" &&
    parsed.username === "" &&
    parsed.password === ""
  );
}

function linkOf(annot: unknown): KeptLink | undefined {
  if (!(annot instanceof PDFDict)) return undefined;
  if (annot.lookup(PDFName.of("Subtype")) !== PDFName.of("Link")) return undefined;
  const rect = annot.lookup(PDFName.of("Rect"));
  if (!(rect instanceof PDFArray) || rect.size() !== 4) return undefined;
  const numbers: number[] = [];
  for (let i = 0; i < 4; i++) {
    const value = rect.lookup(i);
    if (!(value instanceof PDFNumber) || !Number.isFinite(value.asNumber())) return undefined;
    numbers.push(value.asNumber());
  }
  const action = annot.lookup(PDFName.of("A"));
  if (!(action instanceof PDFDict) || action.lookup(PDFName.of("S")) !== PDFName.of("URI")) {
    return undefined;
  }
  const target = action.lookup(PDFName.of("URI"));
  if (!(target instanceof PDFString)) return undefined;
  const bytes = target.asBytes();
  if (bytes.length > MAX_URI_BYTES) return undefined;
  const uri = String.fromCharCode(...bytes);
  return isSafeUri(uri) ? { rect: numbers, uri } : undefined;
}

function keptLinks(page: PDFDict): KeptLink[] {
  const annots = page.lookup(PDFName.of("Annots"));
  if (!(annots instanceof PDFArray)) return [];
  const kept: KeptLink[] = [];
  for (let i = 0; i < annots.size(); i++) {
    const link = linkOf(annots.lookup(i));
    if (link !== undefined) kept.push(link);
  }
  return kept;
}

function attachLinks(doc: PDFDocument, page: PDFDict, links: readonly KeptLink[]): void {
  if (links.length === 0) return;
  const refs = links.map((link) =>
    doc.context.register(
      doc.context.obj({
        Type: "Annot",
        Subtype: "Link",
        Rect: [...link.rect],
        Border: [0, 0, 0],
        A: { S: "URI", URI: PDFString.of(link.uri) },
      }),
    ),
  );
  page.set(PDFName.of("Annots"), doc.context.obj(refs));
}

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
  const pages = new Set<PDFDict>(doc.getPages().map((page) => page.node as PDFDict));
  const annots = PDFName.of("Annots");
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    const dict = dictOf(object);
    if (!dict) continue;
    for (const key of LEAK_KEYS) {
      if (key === annots && pages.has(dict)) continue;
      assert(!dict.has(key), `the sanitized PDF still has ${key.asString()}`);
    }
  }
  for (const page of pages) assertLinks(page);
}

function sortedKeys(dict: PDFDict): string {
  return dict
    .keys()
    .map((key) => key.asString())
    .sort()
    .join(",");
}

function assertLinks(page: PDFDict): void {
  const annots = page.lookup(PDFName.of("Annots"));
  if (annots === undefined) return;
  assert(
    annots instanceof PDFArray && annots.size() > 0,
    "the page annotation list is empty or malformed",
  );
  for (let i = 0; i < annots.size(); i++) {
    const annot: unknown = annots.lookup(i);
    assert(annot instanceof PDFDict, "a page annotation is not a dictionary");
    assert(
      sortedKeys(annot) === "/A,/Border,/Rect,/Subtype,/Type" &&
        annot.lookup(PDFName.of("Type")) === PDFName.of("Annot"),
      "a page annotation is not a minimal link",
    );
    const action = annot.lookup(PDFName.of("A"));
    assert(
      action instanceof PDFDict && sortedKeys(action) === "/S,/URI",
      "a link action is not a minimal URI action",
    );
    const border = annot.lookup(PDFName.of("Border"));
    assert(border instanceof PDFArray && border.size() === 3, "a link border is malformed");
    const link = linkOf(annot);
    assert(link !== undefined, "a page annotation is not an https link");
  }
}

/**
 * Rewrites a PDF into a fresh document of only its pages. Info, XMP, open action, script,
 * attachment and earlier revisions are dropped; the sole annotations kept are https links,
 * rebuilt as minimal dictionaries. Saved without object streams; the digest is of the new
 * bytes. Run it in a child process; a hostile page tree can take unbounded time and memory.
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
  const links = source.getPages().map((page) => keptLinks(page.node as PDFDict));
  for (const page of source.getPages()) {
    for (const key of page.node.keys()) {
      if (!PAGE_KEYS.has(key.decodeText())) page.node.delete(key);
    }
  }
  const target = await PDFDocument.create({ updateMetadata: false });
  for (const page of await target.copyPages(source, [...Array(pages).keys()])) target.addPage(page);
  scrub(target);
  target.getPages().forEach((page, i) => {
    attachLinks(target, page.node as PDFDict, links[i] ?? []);
  });
  assertClean(target);
  const pdf = await target.save({ useObjectStreams: false });
  if (pdf.length > MAX_PDF_BYTES) {
    return { ok: false, reason: `the file is larger than ${MAX_PDF_BYTES} bytes` };
  }
  const sha256 = createHash("sha256").update(pdf).digest("hex");
  return { ok: true, pages, size: pdf.length, sha256, pdf };
}
