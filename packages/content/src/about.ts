import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Document, parseDocument } from "yaml";
import { assertNotProduction } from "../../../fixtures/guard";
import { FrontMatterError, MAX_FRONT_MATTER_CHARS, MAX_SOURCE_CHARS } from "./frontmatter";
import { ContentError, type LoadOptions } from "./load";

export type Handle = { readonly label: string; readonly url: string };

export type Profile = {
  readonly name?: string;
  readonly shortBio?: string;
  readonly longBio?: string;
  readonly handles: readonly Handle[];
  readonly body: string;
  readonly unknownKeys: readonly string[];
  readonly origin: "content" | "fixtures";
};

const FRONT_MATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const CONTROL_CHARS = /\p{Cc}/u;
const MAX_FILE_BYTES = MAX_SOURCE_CHARS * 4;
const MAX_ALIASES = 20;
const MAX_NAME = 100;
const MAX_SHORT_BIO = 300;
const MAX_LONG_BIO = 4_000;
const MAX_HANDLES = 10;
const MAX_LABEL = 100;
const MAX_URL = 500;
const KNOWN_KEYS = ["name", "short_bio", "long_bio", "handles"];
const KNOWN_HANDLE_KEYS = ["label", "url"];

function fail(field: string, reason: string): never {
  throw new FrontMatterError(field, reason);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(source: Record<string, unknown>, field: string, path: string, max: number): string {
  const value = source[field];
  const name = `${path}${field}`;
  if (typeof value !== "string" || value.trim() === "") fail(name, "must be a non-empty string");
  if (value.length > max) fail(name, `must be at most ${max} characters`);
  if (!value.isWellFormed()) fail(name, "must be well-formed Unicode");
  return value;
}

function optionalText(
  source: Record<string, unknown>,
  field: string,
  max: number,
): string | undefined {
  return source[field] === undefined ? undefined : text(source, field, "", max);
}

function secureUrl(source: Record<string, unknown>, path: string): string {
  const field = `${path}url`;
  const value = text(source, "url", path, MAX_URL);
  if (CONTROL_CHARS.test(value)) fail(field, "must not hold control characters");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail(field, "must be an https URL");
  }
  if (url.protocol !== "https:") fail(field, "must be an https URL");
  if (url.username !== "" || url.password !== "")
    fail(field, "must be an https URL without credentials");
  return value;
}

function parseHandles(raw: unknown, unknownKeys: string[]): Handle[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return fail("handles", "must be a list");
  if (raw.length > MAX_HANDLES) fail("handles", `must hold at most ${MAX_HANDLES} handles`);
  return raw.map((item, index) => {
    const path = `handles[${index}]`;
    if (!isRecord(item)) return fail(path, "must be a mapping");
    for (const key of Object.keys(item)) {
      if (!KNOWN_HANDLE_KEYS.includes(key)) unknownKeys.push(`${path}.${key}`);
    }
    return {
      label: text(item, "label", `${path}.`, MAX_LABEL),
      url: secureUrl(item, `${path}.`),
    };
  });
}

function parseYamlBlock(block: string): Record<string, unknown> {
  if (block.length > MAX_FRONT_MATTER_CHARS) {
    return fail("block", `exceeds ${MAX_FRONT_MATTER_CHARS} characters`);
  }
  const document = parseDocument(block, { schema: "core", merge: false, uniqueKeys: true });
  const problem = document.errors[0] ?? document.warnings[0];
  if (problem !== undefined) fail("block", `is not valid YAML: ${problem.message}`);
  const value: unknown = document.toJS({ maxAliasCount: MAX_ALIASES });
  if (!isRecord(value)) return fail("block", "must be a YAML mapping");
  return value;
}

function parseProfile(source: string, origin: Profile["origin"]): Profile {
  if (source.length > MAX_SOURCE_CHARS) {
    throw new Error(`source exceeds ${MAX_SOURCE_CHARS} characters`);
  }
  const clean = source.replace(/^\uFEFF/, "");
  const match = FRONT_MATTER.exec(clean);
  if (match === null) return fail("block", "is missing");
  const data = parseYamlBlock(match[1] ?? "");
  const body = clean.slice(match[0].length).replace(/^\s*\r?\n/, "");
  const unknownKeys = Object.keys(data).filter((key) => !KNOWN_KEYS.includes(key));
  const name = text(data, "name", "", MAX_NAME);
  const shortBio = optionalText(data, "short_bio", MAX_SHORT_BIO);
  const longBio = optionalText(data, "long_bio", MAX_LONG_BIO);
  const handles = parseHandles(data.handles, unknownKeys);
  return {
    name,
    ...(shortBio === undefined ? {} : { shortBio }),
    ...(longBio === undefined ? {} : { longBio }),
    handles,
    body,
    unknownKeys,
    origin,
  };
}

/**
 * Decodes the bytes of one profile file as strict UTF-8 after a size check. Throws one
 * ContentError naming the file, so a caller holding a snapshot never reads the file again.
 */
export function decodeProfileBytes(bytes: Uint8Array, label = "content/about.md"): string {
  if (bytes.length > MAX_FILE_BYTES) {
    throw new ContentError([`${label}: file is larger than ${MAX_FILE_BYTES} bytes`]);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ContentError([`${label}: is not valid UTF-8`]);
  }
}

/** Parses profile text already read: undefined is the empty profile of a missing file. */
export function parseProfileText(
  source: string | undefined,
  origin: Profile["origin"] = "content",
  label = "content/about.md",
): Profile {
  if (source === undefined) return { handles: [], body: "", unknownKeys: [], origin };
  try {
    return parseProfile(source, origin);
  } catch (error) {
    throw new ContentError([`${label}: ${(error as Error).message}`]);
  }
}

function readProfileFile(root: string, dir: "content" | "fixtures"): string | undefined {
  const label = `${dir}/about.md`;
  const path = join(root, dir, "about.md");
  let real: string;
  try {
    real = realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (real !== join(realpathSync(root), dir, "about.md")) {
    throw new ContentError([`${label}: must not be or sit below a symbolic link`]);
  }
  try {
    return decodeProfileBytes(readFileSync(path), label);
  } catch (error) {
    if (error instanceof ContentError) throw error;
    throw new ContentError([`${label}: ${(error as Error).message}`]);
  }
}

/**
 * Read the owner's profile from `content/about.md` under `options.root`.
 * A missing file is an empty profile and never falls back to a fixture.
 * `MYBLOG_CONTENT=fixtures` reads `fixtures/about.md` instead and a
 * production build refuses it. A symbolic link at or above the file, a bad
 * encoding or an invalid field throws one ContentError naming the file.
 */
export function loadProfile(options: LoadOptions): Profile {
  const env = options.env ?? process.env;
  const source = env.MYBLOG_CONTENT;
  if (source !== undefined && source !== "" && source !== "fixtures") {
    throw new Error(`MYBLOG_CONTENT must be "fixtures" or unset, not ${source}`);
  }
  const forced = source === "fixtures";
  if (forced) assertNotProduction(env);
  const dir = forced ? "fixtures" : "content";
  const origin = forced ? "fixtures" : "content";
  const raw = readProfileFile(options.root, dir);
  return parseProfileText(raw, origin, `${dir}/about.md`);
}

export type ProfileInput = {
  readonly name: string;
  readonly shortBio?: string;
  readonly longBio?: string;
  readonly handles: readonly Handle[];
  readonly body: string;
};

function existingDocument(existing: string | undefined): {
  document: Document;
  data: Record<string, unknown>;
} {
  const fresh = { document: new Document({}, { schema: "core" }), data: {} };
  if (existing === undefined) return fresh;
  const match = FRONT_MATTER.exec(existing.replace(/^\uFEFF/, ""));
  if (match === null) return fresh;
  const block = match[1] ?? "";
  const data = parseYamlBlock(block);
  const document = parseDocument(block, { schema: "core", merge: false, uniqueKeys: true });
  return { document, data };
}

/**
 * Render a profile file from the owner's input, starting from the existing file.
 * Keys this loader does not know, at the top and inside each handle, are kept.
 * A handle's extra keys follow its url, then its label, never its position.
 * The result is checked with the same limits as loadProfile and throws a
 * FrontMatterError when it would not load.
 */
export function serializeProfile(existing: string | undefined, input: ProfileInput): string {
  const { document, data } = existingDocument(existing);
  document.set("name", input.name);
  for (const [key, value] of [
    ["short_bio", input.shortBio],
    ["long_bio", input.longBio],
  ] as const) {
    if (value === undefined) document.delete(key);
    else document.set(key, value);
  }
  const previous = Array.isArray(data.handles) ? data.handles : [];
  if (input.handles.length === 0) {
    document.delete("handles");
  } else {
    const taken = new Set<number>();
    const claim = (
      match: (old: Record<string, unknown>) => boolean,
    ): Record<string, unknown> | undefined => {
      const at = previous.findIndex((old, i) => !taken.has(i) && isRecord(old) && match(old));
      if (at === -1) return undefined;
      taken.add(at);
      return Object.fromEntries(
        Object.entries(previous[at] as Record<string, unknown>).filter(
          ([key]) => !KNOWN_HANDLE_KEYS.includes(key),
        ),
      );
    };
    const extras = input.handles.map((handle) => claim((old) => old.url === handle.url));
    const items = input.handles.map((handle, index) => ({
      label: handle.label,
      url: handle.url,
      ...(extras[index] ?? claim((old) => old.label === handle.label)),
    }));
    document.set("handles", document.createNode(items));
  }
  const front = document.toString({ lineWidth: 0 });
  const out = input.body === "" ? `---\n${front}---\n` : `---\n${front}---\n\n${input.body}`;
  parseProfile(out, "content");
  return out;
}
