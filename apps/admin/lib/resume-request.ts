import { MAX_PDF_BYTES } from "./resume-check.ts";

export const UPLOAD_LIMIT = MAX_PDF_BYTES + 64 * 1024;
export const SMALL_FORM_LIMIT = 4096;

export type Verdict = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/**
 * Decides from the headers alone, before any body byte is read, whether a résumé form post
 * may be parsed. A file form needs a multipart type and a declared length within the upload
 * limit; an action form needs a urlencoded type and a short declared length. A body with no
 * declared length, such as a chunked one, and any other type are refused.
 */
export function judgeForm(contentType: string | null, contentLength: string | null): Verdict {
  const type = (contentType ?? "").split(";")[0]?.trim().toLowerCase();
  const limit =
    type === "multipart/form-data"
      ? UPLOAD_LIMIT
      : type === "application/x-www-form-urlencoded"
        ? SMALL_FORM_LIMIT
        : 0;
  if (limit === 0) return { ok: false, reason: "the request is not a form" };
  if (contentLength === null || !/^\d{1,12}$/.test(contentLength)) {
    return { ok: false, reason: "the request does not declare its length" };
  }
  if (Number(contentLength) > limit) {
    return { ok: false, reason: `the request is larger than ${limit} bytes` };
  }
  return { ok: true };
}
