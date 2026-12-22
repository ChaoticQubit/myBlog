import { type Doc, inlineText, walk } from "./model";

/** Every readable string of the document in reading order, one per line. */
export function plainText(doc: Doc): string {
  const lines: string[] = [];
  for (const visit of walk(doc.blocks)) {
    if (visit.kind === "inline") lines.push(inlineText(visit.content));
    if (visit.kind === "string") lines.push(visit.value);
  }
  return lines.filter((line) => line !== "").join("\n");
}

/** Space separated tokens holding a letter or digit, over the plain text. */
export function wordCount(doc: Doc): number {
  return plainText(doc)
    .split(/\s+/)
    .filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}
