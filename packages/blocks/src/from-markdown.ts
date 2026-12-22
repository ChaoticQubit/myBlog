import assert from "node:assert/strict";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { Align, Block, BlockId, Doc, HeadingLevel, Inline, ListItem, Mark } from "./model";
import { inlineText } from "./model";
import { isSafeHref, MAX_DEPTH, MAX_TABLE_CELLS, parseDoc } from "./parse";

export type Notes = ReadonlyMap<string, readonly Inline[]>;
export type Warning = { readonly line: number; readonly message: string };
export type Import = {
  readonly doc: Doc;
  readonly notes: Notes;
  readonly warnings: readonly Warning[];
};

/** Markdown that cannot become a document: too large or too deeply nested. */
export class MarkdownError extends Error {
  override readonly name = "MarkdownError";
}

const MAX_SOURCE_CHARS = 600_000;
const MAX_PREFIX_DEPTH = 64;
const MAX_TREE_DEPTH = 200;
const MAX_RUNS_IN_CHUNK = 2_000;
const MAX_RUNS = 24_000;
const MAX_BRACKET_DEPTH = 32;
const MAX_SHOWN = 80;
const MARK_ORDER: readonly Mark[] = ["bold", "italic", "strike", "code"];
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const LANGUAGE = /^[A-Za-z0-9_+-]+$/;
const LINE_ENDING = /\r\n|\r|\n/;
const CONTAINERS = /^(?:[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)))*[ \t]*/;
const BULLET_ITEM = /^ {0,3}[-+*][ \t]+\S/;
const DELIMITER_ROW = /^\|(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*$/;
const TOKENS = /\\.|[*_~]+|\[|\]/g;
const MARKER = /^<x-(br|sep|p|cite|list-bullet|list-number|tasks)\s*\/>$/;
const CALLOUT = /^\[!(note|tip|warning)\][ \t]*(?=\r|\n|$)/i;
const UNDEFINED_NOTE = /(?<!\\)\[\^([^\]\s]+)\]/g;
const BARE_ADDRESS = /(?<![\\\w])(?:https?:\/\/|www\.)[\w-]+\.[\w-]|[\w.+-]+@[\w-]+\.[\w.-]*[a-z]/i;

type Node = {
  readonly type: string;
  readonly children?: readonly Node[];
  readonly value?: string;
  readonly url?: string;
  readonly title?: string | null;
  readonly alt?: string | null;
  readonly lang?: string | null;
  readonly meta?: string | null;
  readonly depth?: number;
  readonly ordered?: boolean | null;
  readonly start?: number | null;
  readonly checked?: boolean | null;
  readonly align?: readonly Align[] | null;
  readonly identifier?: string;
  readonly position?: {
    readonly start: { readonly line: number; readonly offset?: number };
    readonly end: { readonly offset?: number };
  };
};

type Plugin = { data(): object };

/**
 * remark-gfm also links bare addresses by rewriting finished text, which
 * ignores backslash escapes. This drops that rewrite and keeps the syntax.
 */
export function withoutTextRewrites(this: Plugin): void {
  const data = this.data() as { fromMarkdownExtensions?: unknown };
  let dropped = 0;
  const strip = (extension: unknown): unknown => {
    if (Array.isArray(extension)) return extension.map(strip);
    const { transforms, ...rest } = extension as { transforms?: unknown };
    if (transforms !== undefined) dropped += 1;
    return rest;
  };
  data.fromMarkdownExtensions = strip(data.fromMarkdownExtensions ?? []);
  assert.equal(dropped, 1, "expected exactly one text rewrite in remark-gfm");
}

const processor = unified().use(remarkParse).use(remarkGfm).use(withoutTextRewrites).freeze();

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && !/[\s\p{P}\p{S}]/u.test(char);
}

function canDelimit(line: string, at: number, run: string): boolean {
  const before = line[at - 1];
  const after = line[at + run.length];
  const spaced = (char: string | undefined) => char === undefined || /\s/.test(char);
  if (spaced(before) && spaced(after)) return false;
  return !(run.startsWith("_") && isWordChar(before) && isWordChar(after));
}

/**
 * The parser is quadratic in nested emphasis and links and recurses on deep
 * containers, so text past these bounds is refused before it is parsed.
 */
function bound(source: string): void {
  const refuse = (line: number, reason: string): never => {
    throw new MarkdownError(`line ${line + 1}: ${reason}`);
  };
  if (source.length > MAX_SOURCE_CHARS) refuse(0, `passes ${MAX_SOURCE_CHARS} characters`);
  const lines = source.split(LINE_ENDING);
  let total = 0;
  let runs = 0;
  let brackets = 0;
  let table = false;
  for (const [index, line] of lines.entries()) {
    const prefix = CONTAINERS.exec(line)?.[0] ?? "";
    const markers = prefix.match(/>|[-+*]|\d+[.)]/g)?.length ?? 0;
    const indent = prefix.length - prefix.trimStart().length;
    if (markers > 0 && markers + indent / 2 > MAX_PREFIX_DEPTH) {
      refuse(index, `nests deeper than ${MAX_PREFIX_DEPTH} containers`);
    }
    const body = line.slice(prefix.length);
    const next = lines[index + 1] ?? "";
    table = body.startsWith("|") && (table || DELIMITER_ROW.test(next.replace(/^[ \t>]*/, "")));
    if (body === "" || table || BULLET_ITEM.test(line)) {
      runs = 0;
      brackets = 0;
    }
    for (const match of body.matchAll(TOKENS)) {
      const token = match[0];
      if (token === "[") brackets += 1;
      else if (token === "]") brackets = Math.max(0, brackets - 1);
      else if (!token.startsWith("\\") && canDelimit(body, match.index, token)) {
        runs += 1;
        total += 1;
      }
      if (brackets > MAX_BRACKET_DEPTH) refuse(index, "nests too many brackets");
      if (runs > MAX_RUNS_IN_CHUNK) refuse(index, "holds too many emphasis marks in one paragraph");
      if (total > MAX_RUNS) refuse(index, "holds too many emphasis marks");
    }
  }
}

function parse(source: string): Node {
  try {
    return processor.parse(source) as Node;
  } catch (error) {
    if (error instanceof RangeError) throw new MarkdownError("nests too deeply to read");
    throw error;
  }
}

function nodesOf(root: Node): Node[] {
  const found: Node[] = [];
  const open: { node: Node; depth: number }[] = [{ node: root, depth: 0 }];
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    const { node, depth } = next;
    if (depth > MAX_TREE_DEPTH) {
      throw new MarkdownError(`nests deeper than ${MAX_TREE_DEPTH} levels`);
    }
    found.push(node);
    const children = node.children ?? [];
    for (let i = children.length - 1; i >= 0; i -= 1) {
      open.push({ node: children[i] as Node, depth: depth + 1 });
    }
  }
  return found;
}

/**
 * Returns the parsed copy of a built document. A limit of the model is a
 * MarkdownError; any other problem is a bug in the conversion.
 */
export function sealed(candidate: unknown): Doc {
  const result = parseDoc(candidate);
  if (result.ok) return result.doc;
  const limit = result.problems.find((p) => /^(passes|nests deeper)/.test(p.reason));
  if (limit) throw new MarkdownError(`${limit.path} ${limit.reason}`);
  assert.fail(`conversion built a bad document: ${JSON.stringify(result.problems.slice(0, 3))}`);
}

const shown = (value: string) =>
  value.length > MAX_SHOWN ? `${value.slice(0, MAX_SHOWN)}...` : value;

function markerOf(node: Node | undefined): string | undefined {
  return node?.type === "html" ? MARKER.exec((node.value ?? "").trim())?.[1] : undefined;
}

function merged(inlines: readonly Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const inline of inlines) {
    const last = out.at(-1);
    if (
      inline.type === "text" &&
      last?.type === "text" &&
      String(last.marks ?? []) === String(inline.marks ?? [])
    ) {
      out[out.length - 1] = { ...last, text: last.text + inline.text };
    } else out.push(inline);
  }
  return out;
}

function textInline(text: string, marks: ReadonlySet<Mark>): Inline[] {
  if (text === "") return [];
  if (marks.size === 0) return [{ type: "text", text }];
  return [{ type: "text", text, marks: MARK_ORDER.filter((mark) => marks.has(mark)) }];
}

const MARK_OF: Readonly<Record<string, Mark>> = {
  strong: "bold",
  emphasis: "italic",
  delete: "strike",
};

/** One conversion: the definitions it can resolve and what it had to report. */
class Reader {
  readonly warnings: Warning[] = [];
  readonly cited = new Set<string>();
  private readonly links = new Map<string, Node>();
  private readonly footnotes = new Map<string, Node>();
  private readonly usedLinks = new Set<string>();
  private ids = 0;

  constructor(
    private readonly source: string,
    nodes: readonly Node[],
  ) {
    for (const node of nodes) {
      const into =
        node.type === "definition"
          ? this.links
          : node.type === "footnoteDefinition"
            ? this.footnotes
            : undefined;
      if (into === undefined) continue;
      const key = node.identifier ?? "";
      if (into.has(key)) this.warn(node, `second definition of "${key}" dropped`);
      else into.set(key, node);
    }
  }

  private warn(node: Node, message: string): void {
    this.warnings.push({ line: node.position?.start.line ?? 1, message });
  }

  private raw(node: Node): string {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    return start === undefined ? "" : this.source.slice(start, end);
  }

  private id(): BlockId {
    this.ids += 1;
    return `b${this.ids}` as BlockId;
  }

  private dropHtml(node: Node): void {
    this.warn(node, `raw HTML dropped: ${shown((node.value ?? "").trim())}`);
  }

  private checkText(node: Node, inLink: boolean): void {
    const raw = this.raw(node);
    for (const match of raw.matchAll(UNDEFINED_NOTE)) {
      this.warn(node, `footnote [^${shown(match[1] ?? "")}] has no definition, kept as text`);
    }
    if (!inLink && BARE_ADDRESS.test(raw))
      this.warn(node, `bare address left as text: ${shown(raw)}`);
  }

  private linked(node: Node, url: string, content: Inline[], inLink: boolean): Inline[] {
    if (inLink) {
      this.warn(node, `link inside a link dropped, its text kept: "${shown(url)}"`);
      return content;
    }
    if (!isSafeHref(url)) {
      this.warn(node, `link dropped, its text kept: "${shown(url)}"`);
      return content;
    }
    return [{ type: "link", href: url, content: merged(content) }];
  }

  private inline(node: Node, marks: ReadonlySet<Mark>, inLink: boolean): Inline[] {
    const inner = (within: boolean) =>
      (node.children ?? []).flatMap((child) => this.inline(child, marks, within));
    switch (node.type) {
      case "text":
        this.checkText(node, inLink);
        return textInline(node.value ?? "", marks);
      case "inlineCode":
        return textInline(
          (node.value ?? "").replace(/\r\n|\r|\n/g, " "),
          new Set([...marks, "code" as const]),
        );
      case "strong":
      case "emphasis":
      case "delete": {
        const added = new Set([...marks, MARK_OF[node.type] as Mark]);
        return (node.children ?? []).flatMap((child) => this.inline(child, added, inLink));
      }
      case "break":
        return [{ type: "break" }];
      case "link":
        if (node.title) this.warn(node, `link title dropped: "${shown(node.title)}"`);
        return this.linked(node, node.url ?? "", inner(true), inLink);
      case "linkReference": {
        const target = this.definition(node);
        if (target.title) this.warn(node, `link title dropped: "${shown(target.title)}"`);
        return this.linked(node, target.url ?? "", inner(true), inLink);
      }
      case "image":
      case "imageReference": {
        const target = node.type === "image" ? node : this.definition(node);
        const alt = shown(node.alt ?? "");
        const address = shown(target.url ?? "");
        this.warn(node, `image dropped: alt "${alt}", address "${address}"`);
        return [];
      }
      case "footnoteReference": {
        const noteId = node.identifier ?? "";
        if (!ID.test(noteId)) {
          this.warn(node, `footnote id "${shown(noteId)}" is not usable, kept as text`);
          return textInline(this.raw(node), marks);
        }
        this.cited.add(noteId);
        return [{ type: "note", noteId }];
      }
      case "html": {
        const marker = markerOf(node);
        if (marker === "br") return [{ type: "break" }];
        if (marker !== "sep" && marker !== "p") this.dropHtml(node);
        return [];
      }
      default:
        this.warn(node, `unsupported Markdown dropped: ${node.type}`);
        return [];
    }
  }

  private definition(node: Node): Node {
    const key = node.identifier ?? "";
    this.usedLinks.add(key);
    return this.links.get(key) ?? node;
  }

  private content(nodes: readonly Node[]): Inline[] {
    return merged(nodes.flatMap((node) => this.inline(node, new Set(), false)));
  }

  private special(paragraph: Node): Block | undefined {
    const [only, ...others] = paragraph.children ?? [];
    if (only === undefined || others.length > 0) return undefined;
    if (only.type === "image") {
      const asset = /^asset:([A-Za-z0-9_-]{1,100})(\?wide)?(\?caption)?$/.exec(only.url ?? "");
      if (!asset) return undefined;
      const caption = only.title ?? (asset[3] ? "" : undefined);
      return {
        id: this.id(),
        type: "image",
        assetId: asset[1] as string,
        alt: only.alt ?? "",
        ...(caption === undefined ? {} : { caption }),
        size: asset[2] ? "wide" : "text",
      };
    }
    if (only.type !== "link") return undefined;
    const video = /^(youtube|vimeo):([A-Za-z0-9_-]{1,64})$/.exec(only.url ?? "");
    if (!video) return undefined;
    const read = this.content(only.children ?? []);
    const title = inlineText(read);
    if (title === "") return undefined;
    if (only.title) this.warn(only, `link title dropped: "${shown(only.title)}"`);
    if (read.some((inline) => inline.type !== "text" || inline.marks !== undefined)) {
      this.warn(only, "formatting in an embed title dropped");
    }
    return {
      id: this.id(),
      type: "embed",
      provider: video[1] as "youtube" | "vimeo",
      videoId: video[2] as string,
      title,
    };
  }

  private paragraph(node: Node): Block[] {
    const special = this.special(node);
    if (special) return [special];
    const content = this.content(node.children ?? []);
    const marked = (node.children ?? []).some((child) => markerOf(child) !== undefined);
    if (content.length === 0 && !marked) return [];
    return [{ id: this.id(), type: "paragraph", content }];
  }

  private html(node: Node): Block[] {
    switch (markerOf(node)) {
      case "br":
        return [{ id: this.id(), type: "paragraph", content: [{ type: "break" }] }];
      case "p":
      case "sep":
        return [{ id: this.id(), type: "paragraph", content: [] }];
      case "list-bullet":
        return [{ id: this.id(), type: "list", style: "bullet", items: [] }];
      case "list-number":
        return [{ id: this.id(), type: "list", style: "number", items: [] }];
      case "tasks":
        return [{ id: this.id(), type: "tasks", items: [] }];
      default:
        this.dropHtml(node);
        return [];
    }
  }

  blocks(nodes: readonly Node[], depth: number): Block[] {
    return nodes.flatMap((node) => this.block(node, depth));
  }

  private block(node: Node, depth: number): Block[] {
    switch (node.type) {
      case "paragraph":
        return this.paragraph(node);
      case "heading": {
        if (node.depth === 1) this.warn(node, "level 1 heading became level 2");
        const level = Math.max(2, node.depth ?? 2) as HeadingLevel;
        const id = this.id();
        return [{ id, type: "heading", level, content: this.content(node.children ?? []) }];
      }
      case "list":
        return this.list(node, depth);
      case "blockquote":
        return this.quote(node, depth);
      case "code":
        return [this.code(node)];
      case "table":
        return [this.table(node)];
      case "thematicBreak":
        return [{ id: this.id(), type: "divider" }];
      case "html":
        return this.html(node);
      case "definition":
      case "footnoteDefinition":
        return [];
      default:
        this.warn(node, `unsupported Markdown dropped: ${node.type}`);
        return [];
    }
  }

  private list(node: Node, depth: number): Block[] {
    const items = node.children ?? [];
    const tasks = items.filter((item) => typeof item.checked === "boolean").length;
    if (tasks > 0 && tasks < items.length) {
      this.warn(node, "list mixing tasks and plain items was split into separate lists");
    }
    if (node.ordered && tasks > 0) this.warn(node, "numbered task list lost its numbers");
    else if (node.ordered && (node.start ?? 1) !== 1) {
      this.warn(node, `numbered list now starts at 1, not ${node.start}`);
    }
    const style = node.ordered ? "number" : "bullet";
    const out: Block[] = [];
    let plain: ListItem[] = [];
    let checks: { checked: boolean; content: Inline[] }[] = [];
    const flush = () => {
      if (plain.length > 0) out.push({ id: this.id(), type: "list", style, items: plain });
      if (checks.length > 0) out.push({ id: this.id(), type: "tasks", items: checks });
      plain = [];
      checks = [];
    };
    for (const item of items) {
      const [first, ...rest] = item.children ?? [];
      const leads =
        first !== undefined &&
        (first.type === "paragraph"
          ? !this.isSpecial(first)
          : ["br", "p", "sep"].includes(markerOf(first) ?? ""));
      const content = !leads
        ? []
        : this.content(first.type === "paragraph" ? (first.children ?? []) : [first]);
      const below = leads ? rest : (item.children ?? []);
      if (typeof item.checked === "boolean") {
        if (plain.length > 0) flush();
        checks.push({ checked: item.checked, content });
        const moved = this.blocks(below, depth);
        if (moved.length === 0) continue;
        this.warn(item, "blocks inside a task item were moved after the list");
        flush();
        out.push(...moved);
        continue;
      }
      if (checks.length > 0) flush();
      const room = depth < MAX_DEPTH;
      const children = this.blocks(below, room ? depth + 1 : depth);
      plain.push({ content, children: room ? children : [] });
      if (room || children.length === 0) continue;
      this.warn(item, "nesting past the limit was flattened");
      flush();
      out.push(...children);
    }
    flush();
    return out;
  }

  private isSpecial(paragraph: Node): boolean {
    const [only, ...others] = paragraph.children ?? [];
    if (only === undefined || others.length > 0) return false;
    if (only.type === "image") return (only.url ?? "").startsWith("asset:");
    return only.type === "link" && /^(youtube|vimeo):/.test(only.url ?? "");
  }

  private quote(node: Node, depth: number): Block[] {
    let children = node.children ?? [];
    let tone: "note" | "tip" | "warning" | undefined;
    const [first] = children;
    const head = first?.type === "paragraph" ? CALLOUT.exec(this.raw(first)) : null;
    if (first && head) {
      tone = head[1]?.toLowerCase() as "note" | "tip" | "warning";
      const [lead, ...others] = first.children ?? [];
      const value = (lead?.value ?? "").replace(/^\[![a-z]+\][ \t]*(\r\n|\r|\n)?/i, "");
      let kept = value === "" ? others : [{ ...(lead as Node), value }, ...others];
      if (value === "" && kept[0]?.type === "break") kept = kept.slice(1);
      children =
        kept.length === 0
          ? children.slice(1)
          : [{ ...first, children: kept }, ...children.slice(1)];
    }
    const last = children.at(-1);
    let cite: string | undefined;
    if (tone === undefined && markerOf(last) === "cite") cite = "";
    else if (tone === undefined && last?.type === "paragraph") {
      const [mark, ...words] = last.children ?? [];
      if (markerOf(mark) === "cite") {
        const read = this.content(words);
        cite = inlineText(read);
        if (read.some((inline) => inline.type !== "text" || inline.marks !== undefined)) {
          this.warn(last, "formatting in a quote citation dropped");
        }
      }
    }
    if (cite !== undefined) children = children.slice(0, -1);
    const room = depth < MAX_DEPTH;
    const id = this.id();
    const inside = this.blocks(children, room ? depth + 1 : depth);
    if (!room && inside.length > 0) {
      this.warn(node, "nesting past the limit was flattened");
      if (!cite) return inside;
      return [...inside, { id, type: "paragraph", content: [{ type: "text", text: cite }] }];
    }
    if (tone) return [{ id, type: "callout", tone, children: inside }];
    return [{ id, type: "quote", children: inside, ...(cite === undefined ? {} : { cite }) }];
  }

  private code(node: Node): Block {
    let language = node.lang ?? null;
    let meta = node.meta ?? "";
    let caption: string | undefined;
    if (meta.startsWith('caption="') && meta.endsWith('"') && meta.length >= 'caption=""'.length) {
      caption = meta.slice('caption="'.length, -1);
      meta = "";
      if (language === ".") language = null;
    }
    if (meta !== "") this.warn(node, `code fence info dropped: "${shown(meta)}"`);
    if (language !== null && !LANGUAGE.test(language)) {
      this.warn(node, `code language dropped: "${shown(language)}"`);
      language = null;
    }
    return {
      id: this.id(),
      type: "code",
      language,
      code: node.value ?? "",
      ...(caption === undefined ? {} : { caption }),
    };
  }

  private table(node: Node): Block {
    const [head, ...body] = node.children ?? [];
    const width = head?.children?.length ?? 0;
    if (width * (body.length + 1) > MAX_TABLE_CELLS) {
      throw new MarkdownError(`a table passes ${MAX_TABLE_CELLS} table cells`);
    }
    const row = (from: Node | undefined): Inline[][] => {
      const cells = from?.children ?? [];
      for (const extra of cells.slice(width)) {
        const text = shown(inlineText(this.content(extra.children ?? [])));
        this.warn(extra, `table cell dropped, the row is wider than its header: "${text}"`);
      }
      return Array.from({ length: width }, (_, i) => this.content(cells[i]?.children ?? []));
    };
    return {
      id: this.id(),
      type: "table",
      align: Array.from({ length: width }, (_, i) => node.align?.[i] ?? null),
      header: row(head),
      rows: body.map(row),
    };
  }

  private flattened(node: Node): Inline[][] {
    if (node.type === "footnoteDefinition" || node.type === "definition") return [];
    if (node.type === "paragraph") return [this.content(node.children ?? [])];
    if (node.type === "heading" || node.type === "tableCell") {
      return [this.content(node.children ?? [])];
    }
    if (node.type === "code")
      return [textInline((node.value ?? "").replace(/\s+/g, " "), new Set(["code"]))];
    if (node.type === "html") return [this.content([node])];
    return (node.children ?? []).flatMap((child) => this.flattened(child));
  }

  private note(key: string, node: Node): Inline[] {
    const children = node.children ?? [];
    const [only] = children;
    const simple =
      children.length === 0 ||
      (children.length === 1 &&
        (only?.type === "paragraph" || ["br", "p", "sep"].includes(markerOf(only) ?? "")));
    if (!simple) this.warn(node, `footnote "${key}" holds more than inline content, flattened`);
    const parts = children.flatMap((child) => this.flattened(child));
    return merged(
      parts
        .filter((part) => part.length > 0)
        .flatMap((part, i) => (i === 0 ? part : [{ type: "break" as const }, ...part])),
    );
  }

  notes(): Map<string, Inline[]> {
    const notes = new Map<string, Inline[]>();
    for (const [key, node] of this.footnotes) {
      if (ID.test(key)) notes.set(key, this.note(key, node));
      else this.warn(node, `footnote "${shown(key)}" dropped, its id is not usable`);
    }
    for (const [key, node] of this.footnotes) {
      if (notes.has(key) && !this.cited.has(key)) {
        this.warn(node, `footnote "${key}" is never referenced`);
      }
    }
    return notes;
  }

  unused(): void {
    for (const [key, node] of this.links) {
      if (!this.usedLinks.has(key))
        this.warn(node, `link definition "${shown(key)}" is never used`);
    }
  }
}

/**
 * Reads a Markdown body without front matter. Everything it drops or changes is
 * named in `warnings`; text it cannot take at all throws a MarkdownError.
 */
export function fromMarkdown(source: string): Import {
  assert.equal(typeof source, "string", "source must be a string");
  bound(source);
  const clean = source.toWellFormed().replaceAll("\u0000", "\ufffd");
  const root = parse(clean);
  const reader = new Reader(clean, nodesOf(root));
  if (clean !== source) {
    reader.warnings.push({ line: 1, message: "null or unpaired characters were replaced" });
  }
  const blocks = reader.blocks(root.children ?? [], 1);
  const notes = reader.notes();
  reader.unused();
  const doc = sealed({ version: 1, blocks });
  sealed({
    version: 1,
    blocks: [...notes.values()].map((content, i) => ({
      id: `n${i}`,
      type: "paragraph",
      content,
    })),
  });
  return { doc, notes, warnings: reader.warnings.sort((a, b) => a.line - b.line) };
}
