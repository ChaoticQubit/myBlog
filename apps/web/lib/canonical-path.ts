const ESCAPE = /%([0-9A-Fa-f]{2})/g;
const UNRESERVED = /^[A-Za-z0-9\-._~]$/;

/**
 * Returns the canonical spelling of a raw URL path: percent-escapes of
 * unreserved characters (A-Z a-z 0-9 - . _ ~) are decoded and every other
 * escape gets uppercase hex digits. Letter case is never changed.
 */
export function canonicalPath(path: string): string {
  return path.replace(ESCAPE, (sequence, hex: string) => {
    const char = String.fromCharCode(Number.parseInt(hex, 16));
    return UNRESERVED.test(char) ? char : sequence.toUpperCase();
  });
}
