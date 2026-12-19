import assert from "node:assert/strict";
import rehypeSanitize from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { bundledLanguages, createCssVariablesTheme, createHighlighter } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { unified } from "unified";
import { MAX_SOURCE_CHARS } from "./frontmatter";

export type Heading = { readonly depth: number; readonly id: string; readonly text: string };

export type RenderedEssay = {
  readonly html: string;
  readonly footnotes: readonly string[];
  readonly headings: readonly Heading[];
};

/**
 * Ids the pages themselves own. A heading can never take one, so an essay
 * cannot capture a jump link or an aria-controls target.
 */
export const RESERVED_IDS: ReadonlySet<string> = new Set([
  "essay",
  "session",
  "session-heading",
  "sources",
  "main",
  "name",
  "essays-heading",
  "shelf-heading",
  "projects-heading",
  "landscape-clip",
  "content",
  "header",
  "footer",
  "nav",
  "search",
  "skip",
  "top",
]);

export const MAX_RENDERED_CHARS = 8_000_000;
export const MAX_TABLE_CELLS = 5_000;

export type RenderLimits = {
  readonly maxRenderedChars: number;
  readonly maxTableCells: number;
};

const DEFAULT_LIMITS: RenderLimits = {
  maxRenderedChars: MAX_RENDERED_CHARS,
  maxTableCells: MAX_TABLE_CELLS,
};

/** An essay whose rendering would pass a size bound, naming the field at fault. */
export class RenderError extends Error {
  readonly field: string;

  constructor(field: string, reason: string) {
    super(`essay ${field} ${reason}`);
    this.name = "RenderError";
    this.field = field;
  }
}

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

const HIGHLIGHT_THEME = createCssVariablesTheme({
  name: "css-variables",
  variablePrefix: "--tok-",
  variableDefaults: {},
  fontStyle: false,
});
const TOKEN_VARIABLE = /^var\(--tok-token-([a-z-]+)\)$/;
const TOKEN_KINDS: ReadonlySet<string> = new Set([
  "constant",
  "string",
  "comment",
  "keyword",
  "parameter",
  "function",
  "string-expression",
  "punctuation",
  "link",
]);

type Highlighter = Awaited<ReturnType<typeof createHighlighter>>;

let highlighter: Promise<Highlighter> | undefined;

function getHighlighter(): Promise<Highlighter> {
  highlighter ??= createHighlighter({
    themes: [HIGHLIGHT_THEME],
    langs: [],
    engine: createJavaScriptRegexEngine(),
  });
  return highlighter;
}

function isBundledLanguage(lang: string): lang is keyof typeof bundledLanguages {
  return Object.hasOwn(bundledLanguages, lang);
}

/** Maps a token color such as `var(--tok-token-keyword)` to a class name. */
function tokenClass(color: string | undefined): string | undefined {
  const kind = color === undefined ? undefined : TOKEN_VARIABLE.exec(color)?.[1];
  return kind !== undefined && TOKEN_KINDS.has(kind) ? `tok-${kind}` : undefined;
}

function languageOf(code: Node): string | undefined {
  const name = (code.properties?.className as string[] | undefined)?.find((c) =>
    c.startsWith("language-"),
  );
  return name?.slice("language-".length);
}

function codeBlocks(tree: Node): Array<{ pre: Node; code: Node; lang: string }> {
  const found: Array<{ pre: Node; code: Node; lang: string }> = [];
  const walk = (node: Node) => {
    if (node.type === "element" && node.tagName === "pre") {
      const code = node.children?.find((child) => child.tagName === "code");
      const lang = code === undefined ? undefined : languageOf(code);
      if (code !== undefined && lang !== undefined) found.push({ pre: node, code, lang });
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return found;
}

/**
 * Highlights fenced code with shiki into token spans that carry only class
 * names, never a style attribute, because the CSP bans inline styles. The
 * colors live in packages/ui/styles/syntax.css for both themes. An unknown
 * language stays plain text.
 */
function highlight() {
  return async (tree: Node) => {
    const blocks = codeBlocks(tree);
    if (blocks.length === 0) return;
    const engine = await getHighlighter();
    for (const { pre, code, lang } of blocks) {
      if (!isBundledLanguage(lang)) continue;
      await engine.loadLanguage(lang);
      const source = nodeText(code).replace(/\n$/, "");
      const lines = engine.codeToTokensBase(source, { lang, theme: HIGHLIGHT_THEME });
      const children: Node[] = [];
      lines.forEach((tokens, index) => {
        if (index > 0) children.push({ type: "text", value: "\n" });
        children.push({
          type: "element",
          tagName: "span",
          properties: { className: ["line"] },
          children: tokens.map((token) => {
            const className = tokenClass(token.color);
            return {
              type: "element",
              tagName: "span",
              properties: className === undefined ? {} : { className: [className] },
              children: [{ type: "text", value: token.content }],
            };
          }),
        });
      });
      code.children = children;
      pre.properties = { ...pre.properties, className: ["shiki"] };
    }
  };
}

function isHeading(node: Node): boolean {
  return node.type === "element" && node.tagName !== undefined && /^h[1-6]$/.test(node.tagName);
}

/**
 * Gives every heading a stable id. Reserved page ids and ids already in the
 * document are never reused. `nextSuffix` remembers the next number for each
 * base so repeated headings cost one lookup each, not a rescan.
 */
function decorate(headings: Heading[]) {
  return () => (tree: Node) => {
    const used = new Set<string>(RESERVED_IDS);
    const nextSuffix = new Map<string, number>();
    const collect = (node: Node) => {
      const id = node.properties?.id;
      if (typeof id === "string") used.add(id);
      for (const child of node.children ?? []) collect(child);
    };
    const claim = (base: string): string => {
      let id = base;
      let n = nextSuffix.get(base) ?? 2;
      while (used.has(id)) {
        id = `${base}-${n}`;
        n += 1;
      }
      nextSuffix.set(base, n);
      used.add(id);
      return id;
    };
    const walk = (node: Node) => {
      if (isHeading(node)) {
        node.properties ??= {};
        if (typeof node.properties.id !== "string") {
          const label = nodeText(node);
          const id = claim(slugify(label));
          node.properties.id = id;
          headings.push({ depth: Number(node.tagName?.slice(1)), id, text: label });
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

/**
 * Counts every table cell the essay will render, padding included, before the
 * tree becomes HTML, so a small table cannot grow into a huge page.
 */
function boundTables(maxCells: number) {
  return () => (tree: Node & { align?: unknown[] }) => {
    let cells = 0;
    const walk = (node: Node & { align?: unknown[] }) => {
      if (node.type === "table") {
        const rows = node.children ?? [];
        const widest = Math.max(
          node.align?.length ?? 0,
          ...rows.map((row) => row.children?.length ?? 0),
        );
        cells += widest * rows.length;
        if (cells > maxCells) {
          throw new RenderError("body", `must hold at most ${maxCells} table cells`);
        }
        return;
      }
      for (const child of node.children ?? []) walk(child);
    };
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
 * to http, https and mailto. Headings get stable, deduplicated ids that never
 * take a reserved page id, and code blocks are highlighted and keyboard
 * focusable so they can scroll. Footnote references stay plain Markdown
 * links, so they read correctly without any script.
 */
export async function renderEssay(
  markdown: string,
  limits: Partial<RenderLimits> = {},
): Promise<RenderedEssay> {
  const bound = { ...DEFAULT_LIMITS, ...limits };
  assert.equal(typeof markdown, "string", "markdown must be a string");
  if (markdown.length > MAX_SOURCE_CHARS) {
    throw new Error(`markdown exceeds ${MAX_SOURCE_CHARS} characters`);
  }
  const footnotes: string[] = [];
  const headings: Heading[] = [];
  const file = await unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(boundTables(bound.maxTableCells))
    .use(collectFootnotes(footnotes))
    .use(remarkRehype, { allowDangerousHtml: false })
    .use(rehypeSanitize, SANITIZE_SCHEMA)
    .use(decorate(headings))
    .use(highlight)
    .use(rehypeStringify, { allowDangerousHtml: false })
    .process(markdown);
  const html = String(file);
  if (html.length > bound.maxRenderedChars) {
    throw new RenderError("body", `must render to at most ${bound.maxRenderedChars} characters`);
  }
  return { html, footnotes, headings };
}
