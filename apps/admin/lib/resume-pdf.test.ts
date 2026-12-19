import { describe, expect, test } from "bun:test";
import { samplePdf } from "../../../fixtures/resume-pdf.ts";
import { compareResume, inspectPdf, MAX_PDF_BYTES } from "./resume-pdf.ts";

const SHA = "b".repeat(64);

describe("inspectPdf", () => {
  test("accepts a one page PDF and reports pages, size and digest", async () => {
    const bytes = await samplePdf(1);
    const result = await inspectPdf(bytes);
    expect(result).toMatchObject({ ok: true, pages: 1, size: bytes.length });
    expect(result.ok && result.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
  test("counts the pages of a longer PDF", async () => {
    expect(await inspectPdf(await samplePdf(3))).toMatchObject({ ok: true, pages: 3 });
  });
  test("refuses bytes that do not start with the PDF magic", async () => {
    expect(await inspectPdf(new TextEncoder().encode("<html>not a pdf</html>"))).toEqual({
      ok: false,
      reason: "the file is not a PDF (missing %PDF- header)",
    });
  });
  test("refuses a file that has the magic bytes but does not open", async () => {
    const corrupt = new TextEncoder().encode("%PDF-1.7\nthis is not a real pdf body at all\n");
    expect(await inspectPdf(corrupt)).toEqual({ ok: false, reason: "the PDF does not open" });
  });
  test("refuses the magic bytes alone", async () => {
    expect((await inspectPdf(new TextEncoder().encode("%PDF-"))).ok).toBe(false);
  });
  test("refuses a file over the size cap without parsing it", async () => {
    const big = new Uint8Array(MAX_PDF_BYTES + 1);
    big.set(new TextEncoder().encode("%PDF-1.7\n"));
    expect(await inspectPdf(big)).toEqual({
      ok: false,
      reason: `the file is larger than ${MAX_PDF_BYTES} bytes`,
    });
  });
  test("refuses an empty file", async () => {
    expect((await inspectPdf(new Uint8Array())).ok).toBe(false);
  });
});

describe("compareResume", () => {
  const active = { sha256: SHA, pages: 2 };
  test("no difference when the declaration matches the active PDF", () => {
    expect(compareResume({ sha256: SHA, pages: 2 }, active)).toEqual([]);
  });
  test("flags a different digest and a different page count", () => {
    const found = compareResume({ sha256: "c".repeat(64), pages: 3 }, active);
    expect(found).toHaveLength(2);
    expect(found.join(" ")).toContain("digest");
    expect(found.join(" ")).toContain("pages");
  });
  test("flags a resume.yaml that declares no PDF while one is active", () => {
    expect(compareResume(undefined, active)).toEqual([
      "content/resume.yaml declares no pdf block, so the active PDF is unpaired",
    ]);
  });
  test("flags a declaration with no active PDF", () => {
    expect(compareResume({ sha256: SHA, pages: 2 }, undefined)).toEqual([
      "content/resume.yaml declares a PDF but none is active",
    ]);
  });
  test("nothing to compare when neither side exists", () => {
    expect(compareResume(undefined, undefined)).toEqual([]);
  });
});
