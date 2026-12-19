import assert from "node:assert/strict";
import { type Dirent, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { assertNotProduction } from "../../../fixtures/guard";
import {
  FRONT_MATTER,
  FrontMatterError,
  fail,
  keysOutside,
  MAX_SLUG,
  MAX_SOURCE_CHARS,
  MAX_SUMMARY,
  MAX_TITLE,
  normalizeDate,
  optionalText,
  parseLinks,
  parseYamlBlock,
  SLUG_PATTERN,
  text,
} from "./frontmatter";
import { ContentError } from "./load";

export const UNFINISHED_STATUSES = [
  "exploring",
  "paused",
  "stopped",
  "resumed",
  "completed",
] as const;

export type UnfinishedStatus = (typeof UNFINISHED_STATUSES)[number];

export type UnfinishedFront = {
  readonly title: string;
  readonly slug: string;
  readonly question: string;
  readonly status: UnfinishedStatus;
  readonly lastTouched: string;
  readonly published: boolean;
  readonly evidence: readonly string[];
  readonly project?: string;
  readonly nextExperiment?: string;
  readonly unknownKeys: readonly string[];
};

export type Unfinished = {
  readonly front: UnfinishedFront;
  readonly body: string;
  readonly file: string;
};

export type PublishedUnfinished = Unfinished & {
  readonly front: UnfinishedFront & { readonly published: true };
};

export type UnfinishedSet = {
  readonly published: readonly PublishedUnfinished[];
  readonly warnings: readonly string[];
  readonly origin: "content" | "fixtures";
};

export type UnfinishedOptions = {
  readonly root: string;
  readonly env?: Record<string, string | undefined>;
};

const MAX_FILE_BYTES = MAX_SOURCE_CHARS * 4;
const ENTRY_FILE = /^(?!\.)(.+)\.(md|markdown)$/i;

const KNOWN_KEYS = [
  "title",
  "slug",
  "question",
  "status",
  "last_touched",
  "published",
  "evidence",
  "project",
  "next_experiment",
];

function parseEvidence(data: Record<string, unknown>): string[] {
  try {
    return parseLinks({ links: data.evidence }, "");
  } catch (error) {
    if (!(error instanceof FrontMatterError)) throw error;
    return fail("evidence", error.message.replace(/^front matter links /, ""));
  }
}

function parseProject(data: Record<string, unknown>): string | undefined {
  const value = data.project;
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > MAX_SLUG || !SLUG_PATTERN.test(value)) {
    fail("project", "must be a lowercase project slug joined by hyphens");
  }
  return value;
}

/**
 * Parse one unfinished entry. The front matter is checked field by field and
 * every invalid field throws a FrontMatterError that names it. An entry is
 * hidden unless `published` is exactly true.
 */
export function parseUnfinished(source: string): { front: UnfinishedFront; body: string } {
  if (source.length > MAX_SOURCE_CHARS) {
    throw new Error(`source exceeds ${MAX_SOURCE_CHARS} characters`);
  }
  const clean = source.replace(/^\uFEFF/, "");
  const match = FRONT_MATTER.exec(clean);
  if (match === null) fail("block", "is missing");
  const data = parseYamlBlock(match[1] ?? "");
  const body = clean.slice(match[0].length).replace(/^\s*\r?\n/, "");
  const slug = text(data, "slug", "", MAX_SLUG);
  if (!SLUG_PATTERN.test(slug)) fail("slug", "must be lowercase words joined by hyphens");
  const status = data.status;
  if (!UNFINISHED_STATUSES.includes(status as UnfinishedStatus)) {
    fail("status", `must be one of ${UNFINISHED_STATUSES.join(", ")}`);
  }
  const published = data.published ?? false;
  if (typeof published !== "boolean") fail("published", "must be true or false");
  if (data.last_touched === undefined) fail("last_touched", "is required");
  const project = parseProject(data);
  const nextExperiment = optionalText(data, "next_experiment", "", MAX_SUMMARY);
  const front: UnfinishedFront = {
    title: text(data, "title", "", MAX_TITLE),
    slug,
    question: text(data, "question", "", MAX_SUMMARY),
    status: status as UnfinishedStatus,
    lastTouched: normalizeDate(data.last_touched, "last_touched"),
    published,
    evidence: parseEvidence(data),
    ...(project === undefined ? {} : { project }),
    ...(nextExperiment === undefined ? {} : { nextExperiment }),
    unknownKeys: keysOutside(data, KNOWN_KEYS, ""),
  };
  return { front, body };
}

/** Trips when an entry that is not published reaches a public result. */
export function assertAllPublished(
  entries: readonly Unfinished[],
): asserts entries is readonly PublishedUnfinished[] {
  for (const entry of entries) {
    assert(entry.front.published === true, `unpublished entry ${entry.file} must never be public`);
  }
}

function isRedirected(root: string, dir: string): boolean {
  try {
    return realpathSync(dir) !== join(realpathSync(root), "content", "unfinished");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function entryFiles(dir: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile() && ENTRY_FILE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

function readEntry(dir: string, name: string, label: string): Unfinished {
  const path = join(dir, name);
  if (statSync(path).size > MAX_FILE_BYTES) {
    throw new Error(`file is larger than ${MAX_FILE_BYTES} bytes`);
  }
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path));
  const { front, body } = parseUnfinished(raw);
  const stem = ENTRY_FILE.exec(name)?.[1];
  if (stem !== front.slug) {
    throw new FrontMatterError("slug", `must equal the file name (${stem}), not ${front.slug}`);
  }
  return { front, body, file: `${label}/${name}` };
}

function readAll(dir: string, label: string, problems: string[]): Unfinished[] {
  const entries: Unfinished[] = [];
  const owner = new Map<string, string>();
  for (const name of entryFiles(dir)) {
    try {
      const entry = readEntry(dir, name, label);
      const other = owner.get(entry.front.slug);
      if (other !== undefined) {
        problems.push(`${entry.file}: slug ${entry.front.slug} is already used by ${other}`);
        continue;
      }
      owner.set(entry.front.slug, entry.file);
      entries.push(entry);
    } catch (error) {
      const reason = error instanceof TypeError ? "is not valid UTF-8" : (error as Error).message;
      problems.push(`${label}/${name}: ${reason}`);
    }
  }
  return entries;
}

function byNewest(a: Unfinished, b: Unfinished): number {
  if (a.front.lastTouched !== b.front.lastTouched) {
    return a.front.lastTouched < b.front.lastTouched ? 1 : -1;
  }
  return a.front.slug < b.front.slug ? -1 : 1;
}

/**
 * The only way for the page, feed, sitemap and search to read the unfinished
 * shelf. It returns published entries, newest first, and never a hidden one.
 * A symbolic link at or above `content/unfinished` is refused. Outside a
 * production build an empty `content/unfinished` falls back to
 * `fixtures/unfinished`; `MYBLOG_CONTENT=fixtures` forces that source and a
 * production build refuses it; a production build with no entries is an
 * empty set. Every invalid file, hidden or not, throws one
 * ContentError that lists them all.
 */
export function loadUnfinished(options: UnfinishedOptions): UnfinishedSet {
  const problems: string[] = [];
  let origin: UnfinishedSet["origin"] = "content";
  const contentDir = join(options.root, "content", "unfinished");
  if (isRedirected(options.root, contentDir)) {
    throw new ContentError(["content/unfinished: must not be or sit below a symbolic link"]);
  }
  const env = options.env ?? process.env;
  const source = env.MYBLOG_CONTENT;
  if (source !== undefined && source !== "" && source !== "fixtures") {
    throw new Error(`MYBLOG_CONTENT must be "fixtures" or unset, not ${source}`);
  }
  const forced = source === "fixtures";
  let entries = forced ? [] : readAll(contentDir, "content/unfinished", problems);
  const emptyContent = entries.length === 0 && problems.length === 0;
  if (forced || (emptyContent && env.VERCEL_ENV !== "production")) {
    assertNotProduction(env);
    origin = "fixtures";
    entries = readAll(
      join(options.root, "fixtures", "unfinished"),
      "fixtures/unfinished",
      problems,
    );
  }
  if (problems.length > 0) throw new ContentError(problems);
  const published = entries.filter((entry) => entry.front.published).sort(byNewest);
  assertAllPublished(published);
  const warnings = entries.flatMap((entry) =>
    entry.front.unknownKeys.map((key) => `${entry.file}: unknown key ${key}`),
  );
  return { published, warnings, origin };
}
