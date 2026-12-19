import { parseDocument } from "yaml";
import { FootnoteError, type NoteBlock, parseNotes } from "./footnotes";
import { parsePin, type SourcePin } from "./pin";
import { RESERVED_SLUGS } from "./reserved";

export type EssayStatus = "draft" | "published" | "withdrawn";
export type UpdateType = "correction" | "judgement";

export type EssayUpdate = {
  readonly id: string;
  readonly date: string;
  readonly section?: string;
  readonly type: UpdateType;
  readonly previous: string;
  readonly current: string;
  readonly reason: string;
  readonly links: readonly string[];
};

export type EssaySession = {
  readonly sources: readonly SourcePin[];
  readonly book?: string;
  readonly film?: string;
  readonly game?: string;
  readonly note?: string;
};

export type EssayFrontMatter = {
  readonly title: string;
  readonly slug: string;
  readonly summary: string;
  readonly tags: readonly string[];
  readonly status: EssayStatus;
  readonly date?: string;
  readonly updated?: string;
  readonly projects: readonly string[];
  readonly previousSlugs: readonly string[];
  readonly session: EssaySession;
  readonly updates: readonly EssayUpdate[];
  readonly notes: readonly NoteBlock[];
  readonly unknownKeys: readonly string[];
};

export type ParsedEssay = { readonly front: EssayFrontMatter; readonly body: string };

export type ParseOptions = { readonly filename?: string };

export const MAX_SOURCE_CHARS = 200_000;
export const MAX_FRONT_MATTER_CHARS = 20_000;
const MAX_ALIASES = 20;
export const MAX_SLUG = 80;
export const MAX_TITLE = 200;
export const MAX_SUMMARY = 500;
const MAX_TAGS = 20;
const MAX_TAG = 40;
const MAX_LIST = 50;
const MAX_UPDATES = 50;
const MAX_UPDATE_TEXT = 1_000;
const MAX_LINKS = 10;
const MAX_LINK = 500;
const MIN_YEAR = 1900;
const MAX_YEAR = 2999;
const MAX_OFFSET_HOURS = 14;
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CONTROL_CHARS = /\p{Cc}/u;
const SITE_BASE = "https://site.invalid";

/** Words the site routes use under /writing, so no essay may take one as a slug. */
export { RESERVED_SLUGS };

const SECTION_PATTERN = /^[\p{L}\p{N}_-]{1,100}$/u;
export const FRONT_MATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const DATE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?\s*(Z|[+-]\d{2}:\d{2})?)?$/;

const KNOWN_KEYS = [
  "title",
  "slug",
  "summary",
  "tags",
  "status",
  "date",
  "updated",
  "projects",
  "previous_slugs",
  "session",
  "updates",
  "notes",
];
const KNOWN_SESSION_KEYS = ["sources", "book", "film", "game", "note"];
const KNOWN_SOURCE_KEYS = ["id", "primary", "repository", "commit", "path", "lines", "label"];
const KNOWN_UPDATE_KEYS = [
  "id",
  "date",
  "section",
  "type",
  "previous",
  "current",
  "reason",
  "links",
];
const STATUSES: readonly EssayStatus[] = ["draft", "published", "withdrawn"];
const UPDATE_TYPES: readonly UpdateType[] = ["correction", "judgement"];

/** A front matter value that failed validation, carrying the field it names. */
export class FrontMatterError extends Error {
  readonly field: string;

  constructor(field: string, reason: string) {
    super(`front matter ${field} ${reason}`);
    this.name = "FrontMatterError";
    this.field = field;
  }
}

export function fail(field: string, reason: string): never {
  throw new FrontMatterError(field, reason);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function text(
  source: Record<string, unknown>,
  field: string,
  path: string,
  max: number,
): string {
  const value = source[field];
  if (typeof value !== "string" || value.trim() === "") {
    fail(`${path}${field}`, "must be a non-empty string");
  }
  if (value.length > max) fail(`${path}${field}`, `must be at most ${max} characters`);
  if (!value.isWellFormed()) fail(`${path}${field}`, "must be well-formed Unicode");
  return value;
}

export function optionalText(
  source: Record<string, unknown>,
  field: string,
  path: string,
  max: number,
): string | undefined {
  return source[field] === undefined ? undefined : text(source, field, path, max);
}

function list(source: Record<string, unknown>, field: string, path: string): unknown[] {
  const value = source[field] ?? [];
  if (!Array.isArray(value)) fail(`${path}${field}`, "must be a list");
  if (value.length > MAX_LIST) fail(`${path}${field}`, `must hold at most ${MAX_LIST} items`);
  return value;
}

function slugList(source: Record<string, unknown>, field: string): string[] {
  const items = list(source, field, "");
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item !== "string" || item.length > MAX_SLUG || !SLUG_PATTERN.test(item)) {
      fail(field, "must be a list of lowercase slugs joined by hyphens");
    }
    if (seen.has(item)) fail(field, `lists ${item} twice`);
    seen.add(item);
  }
  return items as string[];
}

function tagList(source: Record<string, unknown>): string[] {
  const items = list(source, "tags", "");
  if (items.length > MAX_TAGS) fail("tags", `must hold at most ${MAX_TAGS} tags`);
  for (const item of items) {
    if (typeof item !== "string" || item.trim() === "" || item.length > MAX_TAG) {
      fail("tags", `must be a list of non-empty strings of at most ${MAX_TAG} characters`);
    }
  }
  return items as string[];
}

export function keysOutside(
  source: Record<string, unknown>,
  known: readonly string[],
  path: string,
): string[] {
  return Object.keys(source)
    .filter((key) => !known.includes(key))
    .map((key) => `${path}${key}`);
}

function offsetMs(zone: string, field: string): number {
  if (zone === "Z") return 0;
  const sign = zone.startsWith("-") ? -1 : 1;
  const hours = Number(zone.slice(1, 3));
  const minutes = Number(zone.slice(4, 6));
  if (hours > MAX_OFFSET_HOURS || minutes > 59) fail(field, "has an impossible timezone offset");
  return sign * (hours * MS_PER_HOUR + minutes * MS_PER_MINUTE);
}

/**
 * Normalise a date to a UTC instant such as `2026-12-12T00:00:00.000Z`.
 * A bare date means that day at midnight UTC. A time needs an explicit `Z`
 * or `+hh:mm` offset. Impossible days such as 2026-02-30 are rejected.
 */
export function normalizeDate(raw: unknown, field: string): string {
  if (typeof raw !== "string") fail(field, "must be a date written as YYYY-MM-DD");
  const match = DATE_PATTERN.exec(raw.trim());
  if (match === null) {
    fail(field, "must look like YYYY-MM-DD or YYYY-MM-DDThh:mm:ss with Z or a +hh:mm offset");
  }
  const [, year, month, day, hour = "0", minute = "0", second = "0", millis = "0", zone] = match;
  const [y, mo, d, h, mi, s] = [year, month, day, hour, minute, second].map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (y < MIN_YEAR || y > MAX_YEAR) fail(field, `must have a year from ${MIN_YEAR} to ${MAX_YEAR}`);
  if (h > 23 || mi > 59 || s > 59) fail(field, "has an impossible time of day");
  const local = new Date(Date.UTC(y, mo - 1, d, h, mi, s, Number(millis.padEnd(3, "0"))));
  if (local.getUTCFullYear() !== y || local.getUTCMonth() !== mo - 1 || local.getUTCDate() !== d) {
    fail(field, "must be a real calendar date");
  }
  const hasTime = match[4] !== undefined;
  if (hasTime && zone === undefined) fail(field, "needs an explicit timezone (Z or +hh:mm)");
  const shift = zone === undefined ? 0 : offsetMs(zone, field);
  return new Date(local.getTime() - shift).toISOString();
}

/** The `YYYY-MM-DD` day of a normalised UTC date. */
export function calendarDay(normalized: string): string {
  return normalized.slice(0, 10);
}

function parseSource(raw: unknown, index: number): SourcePin {
  const at = `session.sources[${index}]`;
  if (!isRecord(raw)) fail(at, "must be an object");
  const repository = text(raw, "repository", `${at}.`, MAX_LINK);
  const parts = repository.split("/");
  if (parts.length !== 2 || parts.some((part) => part === "")) {
    fail(`${at}.repository`, "must look like owner/name");
  }
  try {
    return parsePin({
      id: raw.id,
      owner: parts[0],
      repo: parts[1],
      commit: raw.commit,
      path: raw.path,
      lines: raw.lines,
      label: raw.label,
      primary: raw.primary ?? false,
    });
  } catch (error) {
    fail(at, `is invalid: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function parseSession(raw: unknown, unknownKeys: string[]): EssaySession {
  if (raw === undefined) return { sources: [] };
  if (!isRecord(raw)) fail("session", "must be an object");
  unknownKeys.push(...keysOutside(raw, KNOWN_SESSION_KEYS, "session."));
  const rawSources = list(raw, "sources", "session.");
  for (const source of rawSources) {
    if (isRecord(source)) {
      unknownKeys.push(...keysOutside(source, KNOWN_SOURCE_KEYS, "session.sources."));
    }
  }
  const sources = rawSources.map(parseSource);
  if (sources.filter((source) => source.primary).length > 1) {
    fail("session.sources", "may mark only one source primary");
  }
  if (new Set(sources.map((source) => source.id)).size !== sources.length) {
    fail("session.sources", "must give each source its own id");
  }
  const copies = (["book", "film", "game", "note"] as const).flatMap((key) => {
    const value = optionalText(raw, key, "session.", key === "note" ? MAX_SUMMARY : MAX_TITLE);
    return value === undefined ? [] : [[key, value] as const];
  });
  return { sources, ...Object.fromEntries(copies) };
}

export function parseLinks(raw: Record<string, unknown>, path: string): string[] {
  const items = list(raw, "links", path);
  if (items.length > MAX_LINKS) fail(`${path}links`, `must hold at most ${MAX_LINKS} links`);
  return items.map((item) => {
    const field = `${path}links`;
    if (typeof item !== "string" || item.length > MAX_LINK) fail(field, "must hold short URLs");
    if (CONTROL_CHARS.test(item)) fail(field, "must not hold control characters");
    const local = item.startsWith("/") && !item.startsWith("//") && !item.includes("\\");
    if (local) {
      if (new URL(item, SITE_BASE).origin !== SITE_BASE) fail(field, "must stay on this site");
    } else {
      let url: URL;
      try {
        url = new URL(item);
      } catch {
        return fail(field, "must hold https URLs or paths starting with /");
      }
      if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
        fail(field, "must hold https URLs without credentials");
      }
    }
    return item;
  });
}

function parseUpdate(raw: unknown, index: number): EssayUpdate {
  const at = `updates[${index}]`;
  if (!isRecord(raw)) fail(at, "must be an object");
  const path = `${at}.`;
  const id = text(raw, "id", path, MAX_SLUG);
  if (!SLUG_PATTERN.test(id)) fail(`${path}id`, "must be lowercase words joined by hyphens");
  const section = optionalText(raw, "section", path, 100);
  if (section !== undefined && !SECTION_PATTERN.test(section)) {
    fail(`${path}section`, "must be a heading id");
  }
  const type = raw.type;
  if (!UPDATE_TYPES.includes(type as UpdateType)) {
    fail(`${path}type`, "must be correction or judgement");
  }
  return {
    id,
    date: normalizeDate(raw.date, `${path}date`),
    ...(section === undefined ? {} : { section }),
    type: type as UpdateType,
    previous: text(raw, "previous", path, MAX_UPDATE_TEXT),
    current: text(raw, "current", path, MAX_UPDATE_TEXT),
    reason: text(raw, "reason", path, MAX_UPDATE_TEXT),
    links: parseLinks(raw, path),
  };
}

function parseUpdates(raw: unknown, unknownKeys: string[]): EssayUpdate[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail("updates", "must be a list");
  if (raw.length > MAX_UPDATES) fail("updates", `must hold at most ${MAX_UPDATES} updates`);
  for (const item of raw) {
    if (isRecord(item)) unknownKeys.push(...keysOutside(item, KNOWN_UPDATE_KEYS, "updates."));
  }
  const updates = raw.map(parseUpdate);
  if (new Set(updates.map((update) => update.id)).size !== updates.length) {
    fail("updates", "must give each update its own id");
  }
  return updates;
}

function parseEssayNotes(raw: unknown, session: EssaySession, unknownKeys: string[]): NoteBlock[] {
  let notes: NoteBlock[];
  try {
    notes = parseNotes(raw, unknownKeys);
  } catch (error) {
    if (error instanceof FootnoteError) fail(error.field, error.reason);
    throw error;
  }
  const pinned = new Set(session.sources.map((pin) => pin.id));
  notes.forEach((note, index) => {
    if (note.kind === "source" && !pinned.has(note.source)) {
      fail(`notes[${index}].source`, `names ${note.source}, which is not a pinned source`);
    }
  });
  return notes;
}

export function parseYamlBlock(block: string): Record<string, unknown> {
  if (block.length > MAX_FRONT_MATTER_CHARS) {
    throw new FrontMatterError("block", `exceeds ${MAX_FRONT_MATTER_CHARS} characters`);
  }
  const document = parseDocument(block, {
    schema: "core",
    merge: false,
    uniqueKeys: true,
  });
  const problem = document.errors[0] ?? document.warnings[0];
  if (problem !== undefined) {
    throw new FrontMatterError("block", `is not valid YAML: ${problem.message}`);
  }
  const value: unknown = document.toJS({ maxAliasCount: MAX_ALIASES });
  if (!isRecord(value)) fail("block", "must be a YAML mapping");
  return value;
}

/** Text of the first level one heading, or undefined when the body has none. */
export function firstHeading(body: string): string | undefined {
  let inFence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^ {0,3}(```|~~~)/.test(line)) inFence = !inFence;
    const heading = inFence ? null : /^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    const value = heading?.[1]?.trim();
    if (value) return value;
  }
  return undefined;
}

function filenameTitle(filename: string): string | undefined {
  const base = filename.replace(/^.*[\\/]/, "").replace(/\.(?:md|markdown)$/i, "");
  const words = base.replace(/[-_]+/g, " ").trim();
  return words === "" ? undefined : words;
}

function resolveTitle(data: Record<string, unknown>, body: string, options: ParseOptions): string {
  if (data.title !== undefined) return text(data, "title", "", MAX_TITLE);
  const fallback =
    firstHeading(body) ??
    (options.filename === undefined ? undefined : filenameTitle(options.filename));
  if (fallback === undefined) fail("title", "must be a non-empty string");
  return fallback.slice(0, MAX_TITLE);
}

/**
 * Split a Markdown source into validated front matter and its body.
 * The YAML is parsed with the core schema only: no custom tags and no
 * merge keys. Unknown keys are listed in `unknownKeys`, never dropped, and
 * every invalid field throws a FrontMatterError that names it. The title
 * falls back to the first level one heading, then to the file name.
 */
export function parseFrontMatter(source: string, options: ParseOptions = {}): ParsedEssay {
  if (source.length > MAX_SOURCE_CHARS) {
    throw new Error(`source exceeds ${MAX_SOURCE_CHARS} characters`);
  }
  const clean = source.replace(/^\uFEFF/, "");
  const match = FRONT_MATTER.exec(clean);
  if (match === null) fail("block", "is missing");
  const data = parseYamlBlock(match[1] ?? "");
  const body = clean.slice(match[0].length).replace(/^\s*\r?\n/, "");
  const unknownKeys = keysOutside(data, KNOWN_KEYS, "");
  const slug = text(data, "slug", "", MAX_SLUG);
  if (!SLUG_PATTERN.test(slug)) fail("slug", "must be lowercase words joined by hyphens");
  if (RESERVED_SLUGS.has(slug)) fail("slug", `must not be the reserved word ${slug}`);
  const status = data.status ?? "draft";
  if (!STATUSES.includes(status as EssayStatus)) {
    fail("status", "must be draft, published or withdrawn");
  }
  const date = data.date === undefined ? undefined : normalizeDate(data.date, "date");
  const updated = data.updated === undefined ? undefined : normalizeDate(data.updated, "updated");
  if (status !== "draft" && date === undefined) fail("date", "is required once an essay is public");
  if (updated !== undefined && date !== undefined && updated < date) {
    fail("updated", "must not be earlier than date");
  }
  const previousSlugs = slugList(data, "previous_slugs");
  if (previousSlugs.includes(slug)) fail("previous_slugs", "must not list the current slug");
  if (previousSlugs.some((old) => RESERVED_SLUGS.has(old))) {
    fail("previous_slugs", "must not list a reserved word");
  }
  const session = parseSession(data.session, unknownKeys);
  const front: EssayFrontMatter = {
    title: resolveTitle(data, body, options),
    slug,
    summary: text(data, "summary", "", MAX_SUMMARY),
    tags: tagList(data),
    status: status as EssayStatus,
    ...(date === undefined ? {} : { date }),
    ...(updated === undefined ? {} : { updated }),
    projects: slugList(data, "projects"),
    previousSlugs,
    session,
    updates: parseUpdates(data.updates, unknownKeys),
    notes: parseEssayNotes(data.notes, session, unknownKeys),
    unknownKeys,
  };
  return { front, body };
}
