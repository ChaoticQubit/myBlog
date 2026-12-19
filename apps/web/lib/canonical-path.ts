import assert from "node:assert/strict";

const LEADING_SEPARATORS = /^[/\\]*/;
const ESCAPE = /%([0-9A-Fa-f]{2})/g;
const UNRESERVED = /^[A-Za-z0-9\-._~]$/;

/**
 * Throws unless the path starts with exactly one "/" that no second "/" or
 * "\\" follows, the shape that can never be read as a protocol-relative URL.
 */
export function assertCanonical(path: string): void {
  assert(
    path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\"),
    "canonical path must start with exactly one slash",
  );
}

/**
 * Returns the canonical spelling of a raw URL path: percent-escapes of
 * unreserved characters (A-Z a-z 0-9 - . _ ~) are decoded and every other
 * escape gets uppercase hex digits. Letter case is never changed. A run of
 * leading "/" or "\\" collapses to one "/" so the result is never a
 * protocol-relative URL.
 */
export function canonicalPath(path: string): string {
  const decoded = path.replace(ESCAPE, (sequence, hex: string) => {
    const char = String.fromCharCode(Number.parseInt(hex, 16));
    return UNRESERVED.test(char) ? char : sequence.toUpperCase();
  });
  const result = decoded.replace(LEADING_SEPARATORS, "/");
  assertCanonical(result);
  return result;
}
