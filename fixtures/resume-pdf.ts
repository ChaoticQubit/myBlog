import { PDFDocument, StandardFonts } from "pdf-lib";

/**
 * Builds a synthetic résumé PDF with the given number of pages, for tests and local runs.
 * The text is always "Sample Person" and the label, never real personal data.
 */
export async function samplePdf(pages = 1, label = "Sample résumé"): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setCreationDate(new Date(0));
  doc.setModificationDate(new Date(0));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) {
    const page = doc.addPage([612, 792]);
    page.drawText(`Sample Person - ${label} - page ${i}`.replace(/[^\x20-\x7e]/g, "e"), {
      x: 72,
      y: 700,
      size: 14,
      font,
    });
  }
  return doc.save();
}
