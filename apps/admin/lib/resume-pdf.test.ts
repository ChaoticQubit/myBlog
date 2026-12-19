import { describe, expect, test } from "bun:test";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString } from "pdf-lib";
import {
  encryptedPdf,
  inheritedPdf,
  KEPT_LINKS,
  LEAK_MARKERS,
  leakyPdf,
  linkedPdf,
  linkKindsPdf,
  manyLinksPdf,
  REFUSED_MARKERS,
} from "../../../fixtures/resume-adversarial.ts";
import { samplePdf } from "../../../fixtures/resume-pdf.ts";
import { checkPdf, MAX_PDF_BYTES } from "./resume-check.ts";
import { assertClean, sanitizePdf } from "./resume-pdf.ts";

async function okPdf(bytes: Uint8Array) {
  const result = await sanitizePdf(bytes);
  if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
  return result;
}

async function pageAnnots(pdf: Uint8Array): Promise<PDFDict[]> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const annots = doc.getPage(0).node.lookup(PDFName.of("Annots"), PDFArray);
  return annots.asArray().map((_, i) => annots.lookup(i, PDFDict));
}

function linkOf(annot: PDFDict | undefined): { rect: number[]; uri: string } {
  if (annot === undefined) throw new Error("no annotation");
  const rect = annot.lookup(PDFName.of("Rect"), PDFArray);
  const uri = annot.lookup(PDFName.of("A"), PDFDict).lookup(PDFName.of("URI"), PDFString);
  return {
    rect: rect.asArray().map((_, i) => rect.lookup(i, PDFNumber).asNumber()),
    uri: uri.asString(),
  };
}

describe("sanitizePdf", () => {
  test("accepts a one page PDF and reports pages, size and the digest of the sanitized bytes", async () => {
    const result = await okPdf(await samplePdf(1));
    expect(result.pages).toBe(1);
    expect(result.size).toBe(result.pdf.length);
    expect(result.sha256).toBe(new Bun.CryptoHasher("sha256").update(result.pdf).digest("hex"));
  });
  test("counts the pages of a longer PDF", async () => {
    expect((await okPdf(await samplePdf(3))).pages).toBe(3);
  });
  test("sanitizing twice gives the same bytes", async () => {
    const once = await okPdf(await samplePdf(2));
    const twice = await okPdf(once.pdf);
    expect(twice.sha256).toBe(once.sha256);
  });
  test("keeps the page text", async () => {
    const result = await okPdf(linkedPdf());
    expect(new TextDecoder("latin1").decode(result.pdf)).toContain("synthetic page");
  });
  test("a leaky file loses every marker, the Info dictionary and all active content", async () => {
    const input = new TextDecoder("latin1").decode(leakyPdf());
    for (const marker of LEAK_MARKERS) expect(input).toContain(marker);
    const result = await okPdf(leakyPdf());
    const raw = new TextDecoder("latin1").decode(result.pdf);
    for (const marker of LEAK_MARKERS) expect(raw).not.toContain(marker);
    for (const key of [
      "/Info",
      "/OpenAction",
      "/AA",
      "/JS",
      "/EmbeddedFile",
      "/Metadata",
      "/Annots",
      "/PieceInfo",
      "/Prev",
    ]) {
      expect(raw).not.toContain(key);
    }
    const reloaded = await PDFDocument.load(result.pdf, { updateMetadata: false });
    expect(reloaded.context.trailerInfo.Info).toBeUndefined();
    expect(reloaded.getPageCount()).toBe(1);
    expect(raw).toContain("current page");
  });
  test("page attributes inherited from the Pages node survive", async () => {
    const result = await okPdf(inheritedPdf());
    const page = (await PDFDocument.load(result.pdf, { updateMetadata: false })).getPage(0);
    expect(page.getSize()).toEqual({ width: 300, height: 400 });
    expect(page.getRotation().angle).toBe(90);
    expect(page.node.Resources()?.has(PDFName.of("Font"))).toBe(true);
  });
  test("an https link survives with its rectangle and address and is clickable", async () => {
    const result = await okPdf(linkedPdf());
    const annots = await pageAnnots(result.pdf);
    expect(annots).toHaveLength(1);
    expect(linkOf(annots[0])).toEqual({
      rect: [72, 690, 200, 710],
      uri: "https://example.com/sample",
    });
  });
  test("only the https links of a mixed page survive and every other kind is gone", async () => {
    const input = new TextDecoder("latin1").decode(linkKindsPdf());
    for (const marker of REFUSED_MARKERS) expect(input).toContain(marker);
    const result = await okPdf(linkKindsPdf());
    const raw = new TextDecoder("latin1").decode(result.pdf);
    for (const marker of REFUSED_MARKERS) expect(raw).not.toContain(marker);
    const links = (await pageAnnots(result.pdf)).map(linkOf);
    expect(links).toEqual(KEPT_LINKS.map((kept) => ({ rect: [...kept.rect], uri: kept.uri })));
    for (const key of ["/OpenAction", "/JavaScript", "/GoTo", "/Launch", "/Widget", "/Named"]) {
      expect(raw).not.toContain(key);
    }
  });
  test("a kept annotation is rebuilt with no keys beyond the minimal set", async () => {
    const annots = await pageAnnots((await okPdf(linkKindsPdf())).pdf);
    expect(annots).toHaveLength(2);
    for (const annot of annots) {
      expect(
        annot
          .keys()
          .map((key) => key.decodeText())
          .sort(),
      ).toEqual(["A", "Border", "Rect", "Subtype", "Type"]);
      const action = annot.lookup(PDFName.of("A"), PDFDict);
      expect(
        action
          .keys()
          .map((key) => key.decodeText())
          .sort(),
      ).toEqual(["S", "URI"]);
    }
  });
  test("sanitizing a linked file twice gives the same bytes", async () => {
    const once = await okPdf(linkKindsPdf());
    expect((await okPdf(once.pdf)).sha256).toBe(once.sha256);
  });
  test("a page with 1000 links is sanitized in the child process within the limits", async () => {
    const result = await checkPdf(manyLinksPdf(1000));
    if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
    expect(result.size).toBeLessThanOrEqual(MAX_PDF_BYTES);
    expect(await pageAnnots(result.pdf)).toHaveLength(1000);
  });
  test("refuses an encrypted PDF with the copy to upload instead", async () => {
    expect(await sanitizePdf(encryptedPdf())).toEqual({
      ok: false,
      reason: "the PDF is encrypted; upload an unencrypted copy",
    });
  });
  test("refuses bytes that do not start with the PDF magic", async () => {
    expect(await sanitizePdf(new TextEncoder().encode("<html>not a pdf</html>"))).toEqual({
      ok: false,
      reason: "the file is not a PDF (missing %PDF- header)",
    });
  });
  test("refuses a file that has the magic bytes but does not open", async () => {
    const corrupt = new TextEncoder().encode("%PDF-1.7\nthis is not a real pdf body at all\n");
    expect(await sanitizePdf(corrupt)).toEqual({ ok: false, reason: "the PDF does not open" });
  });
  test("refuses the magic bytes alone and an empty file", async () => {
    expect((await sanitizePdf(new TextEncoder().encode("%PDF-"))).ok).toBe(false);
    expect((await sanitizePdf(new Uint8Array())).ok).toBe(false);
  });
  test("refuses a file over the size cap without parsing it", async () => {
    const big = new Uint8Array(MAX_PDF_BYTES + 1);
    big.set(new TextEncoder().encode("%PDF-1.7\n"));
    expect(await sanitizePdf(big)).toEqual({
      ok: false,
      reason: `the file is larger than ${MAX_PDF_BYTES} bytes`,
    });
  });
  test("refuses a PDF with more pages than the cap", async () => {
    const result = await sanitizePdf(await samplePdf(201));
    expect(result).toEqual({ ok: false, reason: "the PDF must have 1 to 200 pages, not 201" });
  });
});

describe("assertClean", () => {
  test("passes a sanitized document", async () => {
    assertClean(
      await PDFDocument.load((await okPdf(await samplePdf(1))).pdf, { updateMetadata: false }),
    );
  });
  test("trips on an Info dictionary", async () => {
    const doc = await PDFDocument.load(await samplePdf(1));
    doc.setAuthor("SAMPLE-AUTHOR");
    expect(() => assertClean(doc)).toThrow();
  });
  test("trips on a catalog action", async () => {
    const doc = await PDFDocument.load(await samplePdf(1));
    doc.catalog.set(PDFName.of("OpenAction"), doc.context.obj({}));
    expect(() => assertClean(doc)).toThrow();
  });
  test("trips on an empty annotation list", async () => {
    const doc = await PDFDocument.load(await samplePdf(1));
    const page = doc.getPage(0).node as PDFDict;
    page.set(PDFName.of("Annots"), PDFArray.withContext(doc.context));
    expect(() => assertClean(doc)).toThrow();
  });
  test("trips on a page annotation that is not a minimal https link", async () => {
    const bad = [
      { Type: "Annot", Subtype: "Text", Rect: [0, 0, 1, 1] },
      { Type: "Annot", Subtype: "Link", Rect: [0, 0, 1, 1], Border: [0, 0, 0], Contents: "x" },
    ];
    for (const entry of bad) {
      const doc = await PDFDocument.load(await samplePdf(1));
      const page = doc.getPage(0).node as PDFDict;
      page.set(
        PDFName.of("Annots"),
        doc.context.obj([doc.context.register(doc.context.obj(entry))]),
      );
      expect(() => assertClean(doc)).toThrow();
    }
  });
  test("trips on a link whose address is not https", async () => {
    const doc = await PDFDocument.load(await samplePdf(1));
    const action = { S: "URI", URI: PDFString.of("http://example.com/") };
    const entry = {
      Type: "Annot",
      Subtype: "Link",
      Rect: [0, 0, 1, 1],
      Border: [0, 0, 0],
      A: action,
    };
    const page = doc.getPage(0).node as PDFDict;
    page.set(PDFName.of("Annots"), doc.context.obj([doc.context.register(doc.context.obj(entry))]));
    expect(() => assertClean(doc)).toThrow();
  });
  test("trips on an annotation list outside a page", async () => {
    const doc = await PDFDocument.load(await samplePdf(1));
    doc.catalog.set(PDFName.of("Annots"), PDFArray.withContext(doc.context));
    expect(() => assertClean(doc)).toThrow();
  });
});
