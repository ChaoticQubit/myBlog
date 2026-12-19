import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  FRONT_MATTER,
  FrontMatterError,
  MAX_SLUG,
  MAX_SOURCE_CHARS,
  MAX_SUMMARY,
  MAX_TITLE,
  SLUG_PATTERN,
} from "@myblog/content/frontmatter";
import { slugify } from "@myblog/content/render";
import { parseUnfinished, UNFINISHED_STATUSES } from "@myblog/content/unfinished";

export type EntryView = {
  readonly slug: string;
  readonly file: string;
  readonly version: string;
  readonly raw: string;
  readonly published: boolean;
  readonly title?: string;
  readonly status?: string;
  readonly error?: string;
};

/** A request the store refuses: bad slug, link, invalid text or unknown entry. */
export class StoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreError";
  }
}

/** The file changed since the page that sent this request was shown. */
export class ConflictError extends StoreError {
  constructor() {
    super("the entry changed since this page was shown");
    this.name = "ConflictError";
  }
}

/** A create was asked for a slug that already has a file. */
export class ExistsError extends StoreError {
  constructor(slug: string) {
    super(`an entry named ${slug} already exists; nothing was written`);
    this.name = "ExistsError";
  }
}

/** Publish or withdraw was asked for text that differs from the saved file. */
export class UnsavedEditsError extends StoreError {
  constructor() {
    super("the text shown has edits that are not saved; save first, then publish or withdraw");
    this.name = "UnsavedEditsError";
  }
}

/** The repository root: ADMIN_CONTENT_ROOT when set, else two levels above the admin app. */
export function contentRoot(
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): string {
  return env.ADMIN_CONTENT_ROOT || resolve(cwd, "../..");
}

const ENTRY_FILE = /^(?!\.)(.+)\.(md|markdown)$/i;
const PUBLISHED_KEY = /^(["']?)published\1[ \t]*:.*$/m;
const MAX_FILE_BYTES = MAX_SOURCE_CHARS * 4;

function entriesDir(root: string): string {
  const dir = join(root, "content", "unfinished");
  let real: string;
  try {
    real = realpathSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return dir;
    throw error;
  }
  if (real !== join(realpathSync(root), "content", "unfinished")) {
    throw new StoreError("content/unfinished must not be or sit below a symbolic link");
  }
  return dir;
}

function checkSlug(slug: string): void {
  if (slug.length > MAX_SLUG || !SLUG_PATTERN.test(slug)) {
    throw new StoreError("the slug must be lowercase words joined by hyphens");
  }
}

function filesIn(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && ENTRY_FILE.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function versionOf(path: string, raw: Buffer): string {
  const hash = createHash("sha256").update(raw).digest("hex");
  return `${Math.trunc(statSync(path).mtimeMs)}:${hash}`;
}

function describe(dir: string, name: string): EntryView {
  const path = join(dir, name);
  const slug = ENTRY_FILE.exec(name)?.[1] ?? name;
  const buffer = readFileSync(path);
  const raw = buffer.toString("utf8");
  const base = { slug, file: `content/unfinished/${name}`, version: versionOf(path, buffer), raw };
  try {
    if (buffer.length > MAX_FILE_BYTES) throw new Error("file is too large");
    const { front } = parseUnfinished(raw);
    if (front.slug !== slug) {
      throw new FrontMatterError("slug", `must equal the file name (${slug}), not ${front.slug}`);
    }
    return { ...base, published: front.published, title: front.title, status: front.status };
  } catch (error) {
    return { ...base, published: false, error: (error as Error).message };
  }
}

/** Every entry in content/unfinished, hidden or not; an invalid one carries its error. */
export function listEntries(root: string): EntryView[] {
  const dir = entriesDir(root);
  return filesIn(dir).map((name) => describe(dir, name));
}

function locate(root: string, slug: string): { dir: string; name: string; path: string } {
  checkSlug(slug);
  const dir = entriesDir(root);
  const name = filesIn(dir).find((file) => ENTRY_FILE.exec(file)?.[1] === slug);
  if (name === undefined) throw new StoreError(`no entry named ${slug}`);
  const path = join(dir, name);
  return { dir, name, path };
}

/** One entry by slug, or a StoreError when the slug is invalid or unknown. */
export function readEntry(root: string, slug: string): EntryView {
  const { dir, name } = locate(root, slug);
  return describe(dir, name);
}

function replaceFile(dir: string, path: string, text: string): void {
  const staging = join(dir, `.${randomBytes(8).toString("hex")}.tmp`);
  writeFileSync(staging, text, { flag: "wx", mode: 0o644 });
  try {
    renameSync(staging, path);
  } catch (error) {
    unlinkSync(staging);
    throw error;
  }
}

function write(root: string, slug: string, text: string, version: string): void {
  const { dir, path } = locate(root, slug);
  if (text.length > MAX_SOURCE_CHARS) throw new StoreError("the entry is too long");
  let front: ReturnType<typeof parseUnfinished>["front"];
  try {
    front = parseUnfinished(text).front;
  } catch (error) {
    throw new StoreError((error as Error).message);
  }
  if (front.slug !== slug) throw new StoreError(`the slug must stay ${slug}, not ${front.slug}`);
  if (versionOf(path, readFileSync(path)) !== version) throw new ConflictError();
  replaceFile(dir, path, text);
}

/**
 * Replace the text of an existing entry. The text must validate and keep the
 * slug, and `version` must be the one the page showed, else ConflictError.
 * Nothing is created: an unknown slug is refused.
 */
export function saveEntry(root: string, slug: string, text: string, version: string): void {
  write(root, slug, text, version);
}

function withPublished(current: string, published: boolean): string {
  const bom = current.startsWith("\uFEFF") ? "\uFEFF" : "";
  const clean = current.slice(bom.length);
  const match = FRONT_MATTER.exec(clean);
  if (match === null) throw new StoreError("the entry has no front matter block");
  const block = match[1] ?? "";
  const start = match[0].indexOf(block, 3);
  const eol = clean.includes("\r\n") ? "\r\n" : "\n";
  const line = `published: ${published}`;
  const nextBlock = PUBLISHED_KEY.test(block)
    ? block.replace(PUBLISHED_KEY, line)
    : `${block}${eol}${line}`;
  return `${bom}${clean.slice(0, start)}${nextBlock}${clean.slice(start + block.length)}`;
}

function sameText(a: string, b: string): boolean {
  return a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");
}

/**
 * Publish or withdraw an entry by changing only the `published` key inside its
 * front matter. `shownText` is the text the page displayed; when it differs from
 * the file the call is refused so unsaved edits are never published or dropped.
 * The result is reparsed and refused unless `published` equals the request.
 */
export function setPublished(
  root: string,
  slug: string,
  published: boolean,
  version: string,
  shownText?: string,
): void {
  const { path } = locate(root, slug);
  const current = readFileSync(path, "utf8");
  if (shownText !== undefined && !sameText(shownText, current)) throw new UnsavedEditsError();
  const next = withPublished(current, published);
  let parsed: boolean;
  try {
    parsed = parseUnfinished(next).front.published;
  } catch (error) {
    throw new StoreError((error as Error).message);
  }
  if (parsed !== published) {
    throw new StoreError(`could not set published to ${published}; edit the entry by hand`);
  }
  write(root, slug, next, version);
}

export type NewEntry = {
  readonly title: string;
  readonly question: string;
  readonly status?: string;
  readonly body?: string;
};

/**
 * The slug the site derives from a title (the essay heading slugger). A title with no
 * letters or digits, or one that does not reduce to a lowercase ASCII slug of at most
 * MAX_SLUG characters, is refused so the caller never guesses.
 */
export function slugFromTitle(title: string): string {
  if (!/[\p{L}\p{N}]/u.test(title)) throw new StoreError("the title needs letters or digits");
  const slug = slugify(title);
  if (slug.length > MAX_SLUG || !SLUG_PATTERN.test(slug)) {
    throw new StoreError("the title must reduce to a slug of latin letters, digits and hyphens");
  }
  return slug;
}

function isLineBreakOrControl(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029;
}

function oneLine(value: string, name: string, max: number): string {
  const clean = value.trim();
  if (clean === "") throw new StoreError(`the ${name} is required`);
  if (clean.length > max) throw new StoreError(`the ${name} is longer than ${max} characters`);
  if ([...clean].some(isLineBreakOrControl)) {
    throw new StoreError(`the ${name} must be one line`);
  }
  return clean;
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Create a hidden entry content/unfinished/<slug>.md from a title, question, status and
 * body. The slug comes from slugFromTitle; any existing file with that slug (.md or
 * .markdown) refuses with ExistsError and the write itself uses exclusive create, so an
 * entry is never overwritten. The text must pass the loader's parser before it is written.
 */
export function createEntry(root: string, input: NewEntry, today: Date = new Date()): string {
  const title = oneLine(input.title, "title", MAX_TITLE);
  const question = oneLine(input.question, "question", MAX_SUMMARY);
  const status = input.status === undefined || input.status === "" ? "exploring" : input.status;
  if (!(UNFINISHED_STATUSES as readonly string[]).includes(status)) {
    throw new StoreError(`the status must be one of ${UNFINISHED_STATUSES.join(", ")}`);
  }
  const slug = slugFromTitle(title);
  const body = (input.body ?? "").replace(/\r\n/g, "\n").trim();
  const text = [
    "---",
    `title: ${JSON.stringify(title)}`,
    `slug: ${slug}`,
    `question: ${JSON.stringify(question)}`,
    `status: ${status}`,
    `last_touched: ${isoDay(today)}`,
    "published: false",
    "---",
    "",
    body === "" ? "" : `${body}\n`,
  ].join("\n");
  if (text.length > MAX_SOURCE_CHARS) throw new StoreError("the entry is too long");
  let parsed: ReturnType<typeof parseUnfinished>["front"];
  try {
    parsed = parseUnfinished(text).front;
  } catch (error) {
    throw new StoreError((error as Error).message);
  }
  assert(parsed.slug === slug && parsed.title === title, "created entry must round-trip");
  assert(!parsed.published, "a created entry must be hidden");
  const dir = entriesDir(root);
  const existing = filesIn(dir).find((file) => ENTRY_FILE.exec(file)?.[1] === slug);
  if (existing !== undefined) throw new ExistsError(slug);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${slug}.md`);
  assert(
    dirname(resolve(path)) === resolve(dir),
    "the new entry must sit directly in content/unfinished",
  );
  assert(
    resolve(dir) === resolve(root, "content", "unfinished"),
    "entries live in content/unfinished",
  );
  try {
    writeFileSync(path, text, { flag: "wx", mode: 0o644 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new ExistsError(slug);
    throw error;
  }
  return slug;
}
