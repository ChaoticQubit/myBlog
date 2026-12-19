import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { MAX_SOURCE_CHARS, parseFrontMatter } from "@myblog/content/frontmatter";
import type { SourcePin } from "@myblog/content/pin";
import { parse, stringify } from "yaml";

export type Place = "drafts" | "content";
export type EditorFields = {
  title: string;
  slug: string;
  summary: string;
  tags: string;
  status: string;
  date: string;
  extra: string;
  body: string;
};
export type Notice = { kind: "ok" | "error"; text: string };
export type Buffer = {
  place: Place;
  fields: EditorFields;
  base: string;
  notice?: Notice;
};
export type EssayRow = {
  place: Place;
  slug: string;
  title: string;
  status: string;
  date?: string;
  error?: string;
};

export const NO_FILE = "none";
export const NEW_KEY = "new";
const NEW_KEY_FORM = /^new-[0-9a-f]{16}$/;
const MAX_BUFFER_CHARS = MAX_SOURCE_CHARS * 6 + 65_536;
const MAX_SLUG = 100;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const BASE = /^[0-9a-f]{64}$/;
const FRONT_MATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const OWNED_KEYS = ["title", "slug", "summary", "tags", "status", "date"];

/** The owner supplied something the editor cannot save. Answers 400. */
export class EssayInputError extends Error {}

/** The file changed since the page was shown. Answers 409. */
export class ConflictError extends Error {}

export function isSlug(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_SLUG && SLUG.test(value);
}

/** A fresh buffer key for one unsaved new essay, so two open tabs never share a buffer. */
export function newKey(): string {
  return `${NEW_KEY}-${randomBytes(8).toString("hex")}`;
}

export function isNewKey(value: unknown): value is string {
  return typeof value === "string" && NEW_KEY_FORM.test(value);
}

export function isBase(value: unknown): value is string {
  return value === NO_FILE || (typeof value === "string" && BASE.test(value));
}

export function isPlace(value: unknown): value is Place {
  return value === "drafts" || value === "content";
}

export function hashOf(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Trips when a resolved path is not strictly below its directory. */
export function assertInside(dir: string, path: string): void {
  assert(path.startsWith(dir + sep), `path ${path} escapes ${dir}`);
}

function placeParts(place: Place): string[] {
  return place === "drafts" ? ["drafts"] : ["content", "writing"];
}

/**
 * The real directory of a place, or null when it is missing or leaves the project.
 * With create set the directory is made first; a symlink that escapes the root is refused.
 */
function placeDir(root: string, place: Place, create: boolean): string | null {
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    if (!create) return null;
    mkdirSync(root, { recursive: true });
    realRoot = realpathSync(root);
  }
  const wanted = join(realRoot, ...placeParts(place));
  if (create) mkdirSync(resolve(root, ...placeParts(place)), { recursive: true });
  let real: string;
  try {
    real = realpathSync(resolve(root, ...placeParts(place)));
  } catch {
    return null;
  }
  if (real !== wanted) {
    if (create) throw new EssayInputError(`the ${place} folder is not inside the project`);
    return null;
  }
  assertInside(realRoot, real);
  return real;
}

function regularFile(path: string): boolean {
  try {
    const stat = lstatSync(path);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function fail(error: unknown): never {
  if (error instanceof EssayInputError) throw error;
  throw new EssayInputError(error instanceof Error ? error.message : "invalid essay");
}

function parseRecord(text: string, what: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = parse(text);
  } catch (error) {
    return fail(new EssayInputError(`${what} is not valid YAML: ${(error as Error).message}`));
  }
  if (value === null || value === undefined) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new EssayInputError(`${what} must be a mapping`);
  }
  return value as Record<string, unknown>;
}

/** Builds the Markdown file from the editor fields and validates it with the content parser. */
export function assembleSource(fields: EditorFields): string {
  const extra = parseRecord(fields.extra, "the extra front matter");
  for (const key of OWNED_KEYS) {
    if (key in extra) throw new EssayInputError(`${key} belongs to its own field`);
  }
  const data: Record<string, unknown> = {
    title: fields.title,
    slug: fields.slug,
    summary: fields.summary,
    tags: fields.tags
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => tag !== ""),
    status: fields.status,
  };
  if (fields.date.trim() !== "") data.date = fields.date.trim();
  const body = fields.body.replace(/\r\n/g, "\n").replace(/^\s*\n/, "");
  const source = `---\n${stringify({ ...data, ...extra })}---\n\n${body.endsWith("\n") ? body : `${body}\n`}`;
  try {
    parseFrontMatter(source);
  } catch (error) {
    return fail(error);
  }
  return source;
}

/** Splits a stored essay back into editor fields, keeping every other key in the extra YAML. */
export function fieldsFromSource(source: string): EditorFields {
  const match = FRONT_MATTER.exec(source.replace(/^\uFEFF/, ""));
  if (match === null) throw new EssayInputError("the file has no front matter");
  const data = parseRecord(match[1] ?? "", "the front matter");
  const rest = { ...data };
  for (const key of OWNED_KEYS) delete rest[key];
  const text = (value: unknown): string =>
    value === undefined || value === null ? "" : String(value);
  const tags = Array.isArray(data.tags) ? data.tags.map(String).join(", ") : text(data.tags);
  return {
    title: text(data.title),
    slug: text(data.slug),
    summary: text(data.summary),
    tags,
    status: text(data.status) || "draft",
    date: text(data.date),
    extra: Object.keys(rest).length === 0 ? "" : stringify(rest),
    body: source
      .replace(/^\uFEFF/, "")
      .slice(match[0].length)
      .replace(/^\s*\r?\n/, ""),
  };
}

export function readEssay(
  root: string,
  place: Place,
  slug: string,
): { source: string; hash: string } | undefined {
  if (!isSlug(slug)) return undefined;
  const dir = placeDir(root, place, false);
  if (dir === null) return undefined;
  const file = join(dir, `${slug}.md`);
  if (!regularFile(file)) return undefined;
  const source = readFileSync(file, "utf8");
  return { source, hash: hashOf(source) };
}

/** Creates file from temp only if nothing exists there; a file made in the gap answers a conflict. */
function publishNew(temp: string, file: string, slug: string): void {
  try {
    linkSync(temp, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new ConflictError(`${slug} changed since this page was shown`);
    }
    throw error;
  }
}

/**
 * Writes one essay into drafts/ or content/writing/ and returns its slug and new hash.
 * The file name is the validated slug and nothing else. The write is refused with a
 * ConflictError unless base names the hash of the file as the owner last saw it.
 */
export function saveEssay(
  root: string,
  place: Place,
  fields: EditorFields,
  base: string,
  beforePublish: () => void = () => {},
): { slug: string; hash: string } {
  assert(isBase(base), "base must be a hash or the no-file marker");
  const source = assembleSource(fields);
  const slug = parseFrontMatter(source).front.slug;
  if (slug === NEW_KEY || isNewKey(slug)) {
    throw new EssayInputError(`the slug ${slug} is reserved`);
  }
  assert(isSlug(slug), "the parser accepted a slug the editor does not");
  if (place === "content" && fields.status === "draft") {
    throw new EssayInputError("a draft is saved in drafts, never in content");
  }
  const dir = placeDir(root, place, true);
  assert(dir !== null, "a created folder must resolve");
  const file = join(dir, `${slug}.md`);
  assertInside(dir, file);
  const exists = regularFile(file);
  const current = exists ? hashOf(readFileSync(file, "utf8")) : NO_FILE;
  if (!exists) {
    try {
      lstatSync(file);
      throw new EssayInputError(`${slug}.md is not a regular file`);
    } catch (error) {
      if (error instanceof EssayInputError) throw error;
    }
  }
  if (current !== base) throw new ConflictError(`${slug} changed since this page was shown`);
  const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(temp, source, { flag: "wx" });
  try {
    const again = regularFile(file) ? hashOf(readFileSync(file, "utf8")) : NO_FILE;
    if (again !== base) throw new ConflictError(`${slug} changed since this page was shown`);
    beforePublish();
    if (base === NO_FILE) publishNew(temp, file, slug);
    else renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  return { slug, hash: hashOf(source) };
}

export function listEssays(root: string): EssayRow[] {
  const rows: EssayRow[] = [];
  for (const place of ["drafts", "content"] as const) {
    const dir = placeDir(root, place, false);
    if (dir === null) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = /^(.+)\.md$/.exec(entry.name)?.[1];
      if (!entry.isFile() || name === undefined || !isSlug(name)) continue;
      const base = { place, slug: name };
      try {
        const { front } = parseFrontMatter(readFileSync(join(dir, entry.name), "utf8"), {
          filename: name,
        });
        rows.push({
          ...base,
          title: front.title,
          status: front.status,
          ...(front.date === undefined ? {} : { date: front.date }),
        });
      } catch (error) {
        rows.push({ ...base, title: name, status: "invalid", error: (error as Error).message });
      }
    }
  }
  return rows.sort((a, b) => a.place.localeCompare(b.place) || a.slug.localeCompare(b.slug));
}

/**
 * A buffer is identified by place and slug. A new-essay key lives only in drafts and keeps its
 * own file name; every other key is prefixed with its place, which a slug cannot contain.
 */
function bufferFile(root: string, place: Place, key: string): string {
  assert(isSlug(key), "a buffer key must be a slug");
  assert(isPlace(place), "a buffer place must be a place");
  if (isNewKey(key)) assert(place === "drafts", "a new essay buffer lives in drafts");
  const dir = placeDir(root, "drafts", true);
  assert(dir !== null, "the drafts folder must resolve");
  const folder = join(dir, ".preview");
  try {
    const stat = lstatSync(folder);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new EssayInputError("the preview folder is not a plain folder");
    }
  } catch (error) {
    if (error instanceof EssayInputError) throw error;
    mkdirSync(folder);
  }
  if (realpathSync(folder) !== folder) {
    throw new EssayInputError("the preview folder is not inside the project");
  }
  const name = isNewKey(key) ? key : `${place}--${key}`;
  const file = join(folder, `${name}.json`);
  assertInside(folder, file);
  try {
    if (!lstatSync(file).isFile()) throw new EssayInputError(`${name}.json is not a regular file`);
  } catch (error) {
    if (error instanceof EssayInputError) throw error;
  }
  return file;
}

/**
 * Keeps the unsaved form between a preview or pin round trip, in drafts/.preview/.
 * The size bound is the worst case of the form cap: JSON writes a control character as six chars.
 */
export function writeBuffer(root: string, key: string, buffer: Buffer): void {
  const text = JSON.stringify(buffer);
  assert(text.length <= MAX_BUFFER_CHARS, "the buffer is larger than any form can produce");
  const file = bufferFile(root, buffer.place, key);
  const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, text, { flag: "wx" });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

function isFields(value: unknown): value is EditorFields {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return [...OWNED_KEYS, "extra", "body"].every((key) => typeof record[key] === "string");
}

export function readBuffer(root: string, place: Place, key: string): Buffer | undefined {
  if (!isSlug(key) || !isPlace(place)) return undefined;
  if (isNewKey(key) && place !== "drafts") return undefined;
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(bufferFile(root, place, key), "utf8"));
  } catch {
    return undefined;
  }
  const record = value as Partial<Buffer> | null;
  if (record === null || typeof record !== "object") return undefined;
  if (record.place !== place || !isBase(record.base) || !isFields(record.fields)) return undefined;
  return record as Buffer;
}

/** Adds a verified pin to session.sources of the extra YAML; a repeated id is refused. */
export function appendPin(
  extra: string,
  pin: Omit<SourcePin, "commit"> & { commit: string },
): string {
  const record = parseRecord(extra, "the extra front matter");
  const session = record.session ?? {};
  if (session === null || typeof session !== "object" || Array.isArray(session)) {
    throw new EssayInputError("session must be a mapping");
  }
  const sessionRecord = session as Record<string, unknown>;
  const sources = sessionRecord.sources ?? [];
  if (!Array.isArray(sources)) throw new EssayInputError("session.sources must be a list");
  if (sources.some((item) => (item as { id?: unknown } | null)?.id === pin.id)) {
    throw new EssayInputError(`a source with the id ${pin.id} already exists`);
  }
  sources.push({
    id: pin.id,
    primary: pin.primary,
    repository: `${pin.owner}/${pin.repo}`,
    commit: pin.commit,
    path: pin.path,
    ...(pin.lines === undefined ? {} : { lines: [pin.lines.start, pin.lines.end] }),
    label: pin.label,
  });
  return stringify({ ...record, session: { ...sessionRecord, sources } });
}

/**
 * Stores the shelf shown "At the moment" in session.book, film and game of the extra YAML.
 * The values are plain strings, so the essay keeps its own copy; a kind with no entry is
 * removed, and every other session key is kept.
 */
export function appendShelfSnapshot(
  extra: string,
  snapshot: { book?: string; film?: string; game?: string },
): string {
  const record = parseRecord(extra, "the extra front matter");
  const session = record.session ?? {};
  if (session === null || typeof session !== "object" || Array.isArray(session)) {
    throw new EssayInputError("session must be a mapping");
  }
  const { book: _book, film: _film, game: _game, ...rest } = session as Record<string, unknown>;
  const copy: Record<string, string> = {};
  for (const kind of ["book", "film", "game"] as const) {
    const title = snapshot[kind];
    if (typeof title === "string") copy[kind] = `${title}`;
  }
  return stringify({ ...record, session: { ...rest, ...copy } });
}

/** Removes the preview buffer once its essay is saved. */
export function clearBuffer(root: string, place: Place, key: string): void {
  try {
    rmSync(bufferFile(root, place, key), { force: true });
  } catch (error) {
    if (!(error instanceof EssayInputError)) throw error;
  }
}

/** The project root the editor writes under; MYBLOG_ROOT lets a test point it at a scratch folder. */
export function contentRoot(env: Record<string, string | undefined> = process.env): string {
  return env.MYBLOG_ROOT || resolve(process.cwd(), "../..");
}
