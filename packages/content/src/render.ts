import assert from "node:assert/strict";
import rehypeSanitize from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { parse as parseYaml } from "yaml";
import { parsePin, type SourcePin } from "./pin";

export type RenderedEssay = { readonly html: string; readonly footnotes: readonly string[] };

export type EssayStatus = "draft" | "published";

export type EssaySession = {
  readonly sources: readonly SourcePin[];
  readonly book?: string;
  readonly film?: string;
};

export type FrontMatter = {
  readonly title: string;
  readonly slug: string;
  readonly summary: string;
  readonly tags: readonly string[];
  readonly status: EssayStatus;
  readonly projects: readonly string[];
  readonly date?: string;
  readonly session: EssaySession;
  readonly unknownKeys: readonly string[];
};

export type ParsedEssay = { readonly front: FrontMatter; readonly body: string };

export const MAX_SOURCE_CHARS = 200_000;
const MAX_ALIASES = 20;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const FRONT_MATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const KNOWN_KEYS = ["title", "slug", "summary", "tags", "status", "projects", "date", "session"];
const KNOWN_SESSION_KEYS = ["sources", "book", "film"];
const KNOWN_SOURCE_KEYS = ["id", "primary", "repository", "commit", "path", "lines", "label"];

type Node = {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
};

type Schema = NonNullable<Parameters<typeof rehypeSanitize>[0]>;

const SANITIZE_SCHEMA: Schema = {
  tagNames: [
    "a",
    "blockquote",
    "br",
    "code",
    "del",
    "em",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "input",
    "li",
    "ol",
    "p",
    "pre",
    "section",
    "span",
    "strong",
    "sub",
    "sup",
    "table",
    "tbody",
    "td",
    "th",
    "thead",
    "tr",
    "ul",
  ],
  attributes: {
    a: [
      "href",
      "id",
      "ariaDescribedBy",
      "ariaLabel",
      "dataFootnoteRef",
      "dataFootnoteBackref",
      ["className", "data-footnote-backref"],
    ],
    h1: ["id"],
    h2: ["id", ["className", "sr-only"]],
    h3: ["id"],
    h4: ["id"],
    h5: ["id"],
    h6: ["id"],
    li: ["id", ["className", "task-list-item"]],
    ol: [["className", "contains-task-list"]],
    ul: [["className", "contains-task-list"]],
    input: [["type", "checkbox"], ["disabled", true], "checked"],
    code: [["className", /^language-[A-Za-z0-9_+-]+$/]],
    section: ["dataFootnotes", ["className", "footnotes"]],
    td: ["align"],
    th: ["align"],
  },
  protocols: { href: ["http", "https", "mailto"] },
  clobber: [],
  clobberPrefix: "",
  strip: ["script", "style"],
  required: { input: { type: "checkbox", disabled: true } },
};

function fail(field: string, reason: string): never {
  throw new Error(`front matter ${field} ${reason}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nodeText(node: Node): string {
  if (node.type === "text" || node.type === "inlineCode") return node.value ?? "";
  return (node.children ?? []).map(nodeText).join("");
}

/** Lowercase letters and digits of any script, joined by single hyphens. */
export function slugify(text: string): string {
  const slug = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "section" : slug;
}

function decorate() {
  return (tree: Node) => {
    const used = new Set<string>();
    const collect = (node: Node) => {
      const id = node.properties?.id;
      if (typeof id === "string") used.add(id);
      for (const child of node.children ?? []) collect(child);
    };
    const walk = (node: Node) => {
      if (node.type === "element" && node.tagName !== undefined && /^h[1-6]$/.test(node.tagName)) {
        node.properties ??= {};
        if (node.properties.id === undefined) {
          const base = slugify(nodeText(node));
          let id = base;
          for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
          used.add(id);
          node.properties.id = id;
        }
      }
      if (node.type === "element" && node.tagName === "pre") {
        node.properties = { ...node.properties, tabIndex: 0 };
      }
      for (const child of node.children ?? []) walk(child);
    };
    collect(tree);
    walk(tree);
  };
}

function collectFootnotes(into: string[]) {
  return () => (tree: Node) => {
    const walk = (node: Node) => {
      if (node.type === "footnoteDefinition") into.push(nodeText(node).trim());
      for (const child of node.children ?? []) walk(child);
    };
    walk(tree);
  };
}

/**
 * Render untrusted Markdown to sanitized HTML. Raw HTML is dropped, only an
 * explicit allowlist of tags and attributes survives, and links are limited
 * to http, https and mailto. Headings get stable, deduplicated ids and code
 * blocks become keyboard focusable so they can scroll.
 */
export function renderEssay(markdown: string): RenderedEssay {
  assert.equal(typeof markdown, "string", "markdown must be a string");
  if (markdown.length > MAX_SOURCE_CHARS) {
    throw new Error(`markdown exceeds ${MAX_SOURCE_CHARS} characters`);
  }
  const footnotes: string[] = [];
  const file = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(collectFootnotes(footnotes))
    .use(remarkRehype, { allowDangerousHtml: false })
    .use(rehypeSanitize, SANITIZE_SCHEMA)
    .use(decorate)
    .use(rehypeStringify, { allowDangerousHtml: false })
    .processSync(markdown);
  return { html: String(file), footnotes };
}

function text(source: Record<string, unknown>, field: string, path: string): string {
  const value = source[field];
  if (typeof value !== "string" || value.trim() === "") {
    fail(`${path}${field}`, "must be a non-empty string");
  }
  return value;
}

function optionalText(
  source: Record<string, unknown>,
  field: string,
  path: string,
): string | undefined {
  return source[field] === undefined ? undefined : text(source, field, path);
}

function textList(source: Record<string, unknown>, field: string): string[] {
  const value = source[field] ?? [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item === "")) {
    fail(field, "must be a list of non-empty strings");
  }
  return value as string[];
}

function unknown(source: Record<string, unknown>, known: readonly string[], path: string) {
  return Object.keys(source)
    .filter((key) => !known.includes(key))
    .map((key) => `${path}${key}`);
}

function parseSource(raw: unknown, index: number): SourcePin {
  const at = `session.sources[${index}]`;
  if (!isRecord(raw)) fail(at, "must be an object");
  const repository = text(raw, "repository", `${at}.`);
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
  unknownKeys.push(...unknown(raw, KNOWN_SESSION_KEYS, "session."));
  const rawSources = raw.sources ?? [];
  if (!Array.isArray(rawSources)) fail("session.sources", "must be a list");
  rawSources.forEach((source) => {
    if (isRecord(source))
      unknownKeys.push(...unknown(source, KNOWN_SOURCE_KEYS, "session.sources."));
  });
  const sources = rawSources.map(parseSource);
  const primaries = sources.filter((source) => source.primary).length;
  if (primaries > 1) fail("session.sources", "may mark only one source primary");
  const book = optionalText(raw, "book", "session.");
  const film = optionalText(raw, "film", "session.");
  return {
    sources,
    ...(book === undefined ? {} : { book }),
    ...(film === undefined ? {} : { film }),
  };
}

function parseYamlBlock(block: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = parseYaml(block, { maxAliasCount: MAX_ALIASES, uniqueKeys: true });
  } catch (error) {
    throw new Error(
      `front matter is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(value)) fail("block", "must be a YAML mapping");
  return value;
}

/**
 * Split a Markdown source into validated front matter and its body.
 * Unknown keys are listed in `unknownKeys` instead of being dropped, and
 * every invalid field throws an error that names it.
 */
export function parseFrontMatter(source: string): ParsedEssay {
  if (source.length > MAX_SOURCE_CHARS) {
    throw new Error(`source exceeds ${MAX_SOURCE_CHARS} characters`);
  }
  const clean = source.replace(/^\uFEFF/, "");
  const match = FRONT_MATTER.exec(clean);
  if (match === null) fail("block", "is missing");
  const data = parseYamlBlock(match[1] ?? "");
  const unknownKeys = unknown(data, KNOWN_KEYS, "");
  const slug = text(data, "slug", "");
  if (!SLUG_PATTERN.test(slug)) fail("slug", "must be lowercase words joined by hyphens");
  const status = data.status ?? "draft";
  if (status !== "draft" && status !== "published") fail("status", "must be draft or published");
  const date = data.date === undefined ? undefined : String(data.date);
  if (date !== undefined && !DATE_PATTERN.test(date)) fail("date", "must look like YYYY-MM-DD");
  const front: FrontMatter = {
    title: text(data, "title", ""),
    slug,
    summary: text(data, "summary", ""),
    tags: textList(data, "tags"),
    status,
    projects: textList(data, "projects"),
    ...(date === undefined ? {} : { date }),
    session: parseSession(data.session, unknownKeys),
    unknownKeys,
  };
  return { front, body: clean.slice(match[0].length).replace(/^\s*\r?\n/, "") };
}
