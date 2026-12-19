import assert from "node:assert/strict";

export type Sha = string & { readonly brand: "Sha40" };
export type LineRange = { readonly start: number; readonly end: number };
export type SourcePin = {
  readonly id: string;
  readonly owner: string;
  readonly repo: string;
  readonly commit: Sha;
  readonly path: string;
  readonly lines?: LineRange;
  readonly label: string;
  readonly primary: boolean;
};

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const MARKDOWN_PATTERN = /\.(?:md|markdown|mdown|mkdn)$/i;

function fail(field: string, reason: string): never {
  throw new Error(`pin.${field} ${reason}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireText(source: Record<string, unknown>, field: string): string {
  const value = source[field];
  if (typeof value !== "string" || value.length === 0) {
    fail(field, "must be a non-empty string");
  }
  return value;
}

function hasForbiddenChar(path: string): boolean {
  for (const char of path) {
    const code = char.codePointAt(0) ?? 0;
    if (char === "\\" || code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function pathProblem(path: string): string | null {
  if (path.startsWith("/")) return "must be relative, not absolute";
  if (!path.isWellFormed()) return "must be well-formed Unicode";
  if (hasForbiddenChar(path)) return "must not contain backslashes or control characters";
  for (const segment of path.split("/")) {
    if (segment === "") return "must not contain an empty segment";
    if (segment === "." || segment === "..") return "must not contain a . or .. segment";
  }
  return null;
}

function parseLines(value: unknown): LineRange {
  const pair =
    Array.isArray(value) && value.length === 2 ? { start: value[0], end: value[1] } : value;
  if (!isRecord(pair)) fail("lines", "must be [start, end] or an object with start and end");
  const { start, end } = pair;
  if (typeof start !== "number" || !Number.isSafeInteger(start) || start < 1) {
    fail("lines.start", "must be an integer of at least 1");
  }
  if (typeof end !== "number" || !Number.isSafeInteger(end) || end < 1) {
    fail("lines.end", "must be an integer of at least 1");
  }
  if (start > end) fail("lines", "start must not be greater than end");
  return { start, end };
}

/**
 * Validate untrusted pin data into a SourcePin, throwing an error that names
 * the offending field as `pin.<field>`.
 */
export function parsePin(raw: unknown): SourcePin {
  if (!isRecord(raw)) throw new Error("pin: must be an object");
  const id = requireText(raw, "id");
  const label = requireText(raw, "label");

  const owner = requireText(raw, "owner");
  if (!OWNER_PATTERN.test(owner)) {
    fail("owner", "must be 1 to 39 letters, digits or single hyphens, not starting with a hyphen");
  }

  const repo = requireText(raw, "repo");
  if (!REPO_PATTERN.test(repo) || repo === "." || repo === ".." || repo.endsWith(".git")) {
    fail("repo", "must be 1 to 100 letters, digits, dots, hyphens or underscores");
  }

  const commit = raw.commit;
  if (typeof commit !== "string" || !SHA_PATTERN.test(commit)) {
    fail("commit", "must be 40 lowercase hex characters");
  }

  const path = requireText(raw, "path");
  const problem = pathProblem(path);
  if (problem !== null) fail("path", problem);

  if (typeof raw.primary !== "boolean") fail("primary", "must be a boolean");

  const pin: SourcePin = {
    id,
    owner,
    repo,
    commit: commit as Sha,
    path,
    label,
    primary: raw.primary,
    ...(raw.lines === undefined ? {} : { lines: parseLines(raw.lines) }),
  };
  return pin;
}

/**
 * True only when 1 <= start <= end <= lineCount, all being integers.
 * This is the function the proven law req_pin_1__line_range describes.
 */
export function isValidRange(start: number, end: number, lineCount: number): boolean {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return false;
  if (!Number.isSafeInteger(lineCount)) return false;
  return 1 <= start && start <= end && end <= lineCount;
}

function assertPinShape(pin: SourcePin): void {
  assert.ok(SHA_PATTERN.test(pin.commit), "pin commit must be 40 lowercase hex characters");
  assert.equal(pathProblem(pin.path), null, "pin path must be a clean relative path");
  if (pin.lines !== undefined) {
    assert.ok(Number.isSafeInteger(pin.lines.start), "pin line start must be an integer");
    assert.ok(Number.isSafeInteger(pin.lines.end), "pin line end must be an integer");
    assert.ok(pin.lines.start >= 1 && pin.lines.start <= pin.lines.end, "pin lines out of order");
  }
}

/**
 * Permanent GitHub link to the pinned file at its commit, with a line anchor
 * when the pin has lines, and `?plain=1` so Markdown line anchors resolve.
 */
export function pinUrl(pin: SourcePin): string {
  assertPinShape(pin);
  const path = pin.path.split("/").map(encodeURIComponent).join("/");
  const base = `https://github.com/${pin.owner}/${pin.repo}/blob/${pin.commit}/${path}`;
  if (pin.lines === undefined) return base;
  const { start, end } = pin.lines;
  const query = MARKDOWN_PATTERN.test(pin.path) ? "?plain=1" : "";
  const fragment = start === end ? `#L${start}` : `#L${start}-L${end}`;
  return `${base}${query}${fragment}`;
}

/** Link to the pinned commit in its repository. */
export function commitUrl(pin: SourcePin): string {
  assert.ok(SHA_PATTERN.test(pin.commit), "pin commit must be 40 lowercase hex characters");
  return `https://github.com/${pin.owner}/${pin.repo}/commit/${pin.commit}`;
}
