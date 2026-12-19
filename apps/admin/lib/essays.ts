import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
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
): { slug: string; hash: string } {
  assert(isBase(base), "base must be a hash or the no-file marker");
  const source = assembleSource(fields);
  const slug = parseFrontMatter(source).front.slug;
  if (slug === NEW_KEY) throw new EssayInputError(`the slug ${NEW_KEY} is reserved`);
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
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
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

function bufferFile(root: string, key: string): string {
  assert(isSlug(key), "a buffer key must be a slug");
  const dir = placeDir(root, "drafts", true);
  assert(dir !== null, "the drafts folder must resolve");
  const folder = join(dir, ".preview");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${key}.json`);
  assertInside(folder, file);
  return file;
}

/** Keeps the unsaved form between a preview or pin round trip, in drafts/.preview/. */
export function writeBuffer(root: string, key: string, buffer: Buffer): void {
  const text = JSON.stringify(buffer);
  assert(text.length <= MAX_SOURCE_CHARS * 2, "the buffer is larger than any essay");
  writeFileSync(bufferFile(root, key), text);
}

function isFields(value: unknown): value is EditorFields {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return [...OWNED_KEYS, "extra", "body"].every((key) => typeof record[key] === "string");
}

export function readBuffer(root: string, key: string): Buffer | undefined {
  if (!isSlug(key)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(bufferFile(root, key), "utf8"));
  } catch {
    return undefined;
  }
  const record = value as Partial<Buffer> | null;
  if (record === null || typeof record !== "object") return undefined;
  if (!isPlace(record.place) || !isBase(record.base) || !isFields(record.fields)) return undefined;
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

/** Removes the preview buffer once its essay is saved. */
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

export function clearBuffer(root: string, key: string): void {
  rmSync(bufferFile(root, key), { force: true });
}

/** The project root the editor writes under; MYBLOG_ROOT lets a test point it at a scratch folder. */
export function contentRoot(env: Record<string, string | undefined> = process.env): string {
  return env.MYBLOG_ROOT || resolve(process.cwd(), "../..");
}
