import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import {
  fromMarkdown,
  type Warning,
  withoutTextRewrites,
} from "../packages/blocks/src/from-markdown";
import {
  type Block,
  type BlockId,
  type Doc,
  type Inline,
  walk,
} from "../packages/blocks/src/model";
import { isSafeHref } from "../packages/blocks/src/parse";
import { plainText } from "../packages/blocks/src/text";

export type Converted = {
  readonly doc: Doc;
  readonly notes: ReadonlyMap<string, readonly Inline[]>;
  readonly renamed: ReadonlyMap<string, string>;
  readonly warnings: readonly Warning[];
};

export type Visible = {
  readonly text: string;
  readonly codeBlocks: number;
  readonly links: number;
  readonly notes: ReadonlyMap<string, string>;
};

type Node = {
  readonly type: string;
  readonly children?: readonly Node[];
  readonly value?: string;
  readonly url?: string;
  readonly identifier?: string;
  readonly label?: string | null;
  readonly position?: {
    readonly start: { readonly line: number; readonly offset?: number };
    readonly end: { readonly offset?: number };
  };
};

const NOTE_KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const USABLE_FOOTNOTE = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_KEY = 100;
const CALLOUT = /^\[!(note|tip|warning)\][ \t]*(?=\r|\n|$)/i;
const BREAK_MARKER = /^<x-br\s*\/>$/;
const CITE_MARKER = /^<x-cite\s*\/>$/;

const processor = unified().use(remarkParse).use(remarkGfm).use(withoutTextRewrites).freeze();

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

const clean = (source: string) => source.toWellFormed().replaceAll("\u0000", "\ufffd");

function every(node: Node, visit: (node: Node) => void): void {
  visit(node);
  for (const child of node.children ?? []) every(child, visit);
}

function caseClashes(root: Node): Warning[] {
  const spellings = new Map<string, Map<string, number>>();
  every(root, (node) => {
    if (node.type !== "footnoteReference" && node.type !== "footnoteDefinition") return;
    const id = node.identifier ?? "";
    const seen = spellings.get(id) ?? new Map<string, number>();
    const label = node.label ?? id;
    if (!seen.has(label)) seen.set(label, node.position?.start.line ?? 1);
    spellings.set(id, seen);
  });
  return [...spellings.values()]
    .filter((seen) => seen.size > 1)
    .map((seen) => ({
      line: Math.min(...seen.values()),
      message: `footnote ids ${[...seen.keys()].map((label) => `[^${label}]`).join(" and ")} differ only in case; they are one note, and only its first definition is imported`,
    }));
}

function freeKey(id: string, taken: Set<string>): string {
  const base = id.split(/[_-]+/).filter(Boolean).join("-").slice(0, 90) || "note";
  let key = base;
  for (let n = 2; taken.has(key); n += 1) key = `${base}-${n}`;
  taken.add(key);
  return key;
}

function mapInlines(
  content: readonly Inline[],
  change: (noteId: string) => Inline,
): readonly Inline[] {
  return content.map((inline) => {
    if (inline.type === "note") return change(inline.noteId);
    if (inline.type !== "link") return inline;
    return { ...inline, content: mapInlines(inline.content, change) };
  });
}

function mapNotes(doc: Doc, change: (noteId: string) => Inline): Doc {
  const text = JSON.stringify(doc, (_key, value) =>
    value !== null && typeof value === "object" && value.type === "note"
      ? change(value.noteId as string)
      : value,
  );
  return JSON.parse(text) as Doc;
}

/**
 * Reads a body with fromMarkdown and makes its footnotes storable: every id becomes a note key the
 * database accepts, and a footnote cited inside another footnote stays as the text it was.
 */
export function convert(source: string, reserved: readonly string[] = []): Converted {
  const read = fromMarkdown(source);
  const warnings = [...read.warnings, ...caseClashes(processor.parse(clean(source)) as Node)];
  const taken = new Set([...read.notes.keys(), ...reserved]);
  const renamed = new Map<string, string>();
  for (const id of read.notes.keys()) {
    if (NOTE_KEY.test(id) && id.length <= MAX_KEY) continue;
    const key = freeKey(id, taken);
    renamed.set(id, key);
    warnings.push({ line: 0, message: `footnote [^${id}] is stored under the key "${key}"` });
  }
  const keyOf = (id: string) => renamed.get(id) ?? id;
  const notes = new Map<string, readonly Inline[]>();
  for (const [id, content] of read.notes) {
    const flat = mapInlines(content, (inner) => {
      warnings.push({
        line: 0,
        message: `footnote [^${inner}] is cited inside footnote [^${id}], kept there as text`,
      });
      return { type: "text", text: `[^${inner}]` };
    });
    notes.set(keyOf(id), flat);
  }
  const doc = mapNotes(read.doc, (id) => ({ type: "note", noteId: keyOf(id) }));
  return { doc, notes, renamed, warnings };
}

/**
 * The note ids a document cites, each once, in the order it first cites them.
 */
export function citedNotes(doc: Doc): string[] {
  const found = new Set<string>();
  const read = (content: readonly Inline[]) => {
    for (const inline of content) {
      if (inline.type === "note") found.add(inline.noteId);
      if (inline.type === "link") read(inline.content);
    }
  };
  for (const visit of walk(doc.blocks)) if (visit.kind === "inline") read(visit.content);
  return [...found];
}

/**
 * For a document that has no place to store notes: each citation becomes a number and the cited
 * notes follow the text, as the old pages showed them.
 */
export function inlineFootnotes(read: Converted): { doc: Doc; warnings: Warning[] } {
  const cited = citedNotes(read.doc);
  const numbers = new Map(cited.map((id, index) => [id, index + 1]));
  const warnings: Warning[] = [...read.warnings];
  for (const id of read.notes.keys()) {
    if (numbers.has(id)) continue;
    warnings.push({ line: 0, message: `footnote "${id}" is never cited, so it is not imported` });
  }
  if (cited.length === 0) return { doc: read.doc, warnings };
  warnings.push({
    line: 0,
    message: "footnotes can only be notes in an essay; they are now numbered text at the end",
  });
  const marker = (id: string): Inline => ({ type: "text", text: `[${numbers.get(id)}]` });
  const body = mapNotes(read.doc, marker);
  const tail: Block[] = cited.map((id, index) => ({
    id: `f${index + 1}` as BlockId,
    type: "paragraph",
    content: [{ type: "text", text: `[${index + 1}] ` }, ...(read.notes.get(id) ?? [])],
  }));
  const rule: Block = { id: "f0" as BlockId, type: "divider" };
  return { doc: { version: 1, blocks: [...body.blocks, rule, ...tail] }, warnings };
}

class Witness {
  readonly segments: string[] = [];
  codeBlocks = 0;
  links = 0;
  readonly cited: string[] = [];
  private readonly targets = new Map<string, string>();
  readonly definitions = new Map<string, Node>();

  constructor(
    private readonly source: string,
    root: Node,
    private readonly numbered: boolean,
  ) {
    every(root, (node) => {
      const id = node.identifier ?? "";
      if (node.type === "definition" && !this.targets.has(id)) this.targets.set(id, node.url ?? "");
      if (node.type === "footnoteDefinition" && !this.definitions.has(id)) {
        this.definitions.set(id, node);
      }
    });
  }

  private raw(node: Node): string {
    const start = node.position?.start.offset;
    return start === undefined ? "" : this.source.slice(start, node.position?.end.offset);
  }

  private reference(node: Node, inNote: boolean): string {
    const id = node.identifier ?? "";
    if (!USABLE_FOOTNOTE.test(id)) return this.raw(node);
    if (inNote) return `[^${id}]`;
    if (!this.cited.includes(id)) this.cited.push(id);
    return this.numbered ? `[${this.cited.indexOf(id) + 1}]` : "";
  }

  inline(node: Node, counted: boolean, inNote: boolean): string {
    switch (node.type) {
      case "text":
        return node.value ?? "";
      case "inlineCode":
        return (node.value ?? "").replace(/\r\n|\r|\n/g, " ");
      case "break":
        return " ";
      case "html":
        return BREAK_MARKER.test((node.value ?? "").trim()) ? " " : "";
      case "footnoteReference":
        return this.reference(node, inNote);
      case "image":
      case "imageReference":
        return "";
    }
    const link = node.type === "link" || node.type === "linkReference";
    const url = node.url ?? this.targets.get(node.identifier ?? "") ?? "";
    if (link && counted && isSafeHref(url)) this.links += 1;
    return (node.children ?? [])
      .map((child) => this.inline(child, counted && !link, inNote))
      .join("");
  }

  block(node: Node, counted = true): void {
    switch (node.type) {
      case "paragraph":
      case "heading":
        this.segments.push(this.inline(node, counted, false));
        return;
      case "code":
        this.codeBlocks += 1;
        this.segments.push(node.value ?? "");
        return;
      case "table": {
        const width = node.children?.[0]?.children?.length ?? 0;
        for (const row of node.children ?? []) {
          for (const cell of (row.children ?? []).slice(0, width)) {
            this.segments.push(this.inline(cell, counted, false));
          }
        }
        return;
      }
      case "blockquote":
        this.quote(node);
        return;
      case "html":
      case "definition":
      case "footnoteDefinition":
        return;
    }
    for (const child of node.children ?? []) this.block(child, counted);
  }

  private quote(node: Node): void {
    const children = node.children ?? [];
    const [first] = children;
    const callout = first?.type === "paragraph" && CALLOUT.test(this.raw(first));
    const last = children.at(-1);
    for (const child of children) {
      const lead = child.children?.[0];
      const cite =
        !callout &&
        child === last &&
        child.type === "paragraph" &&
        lead?.type === "html" &&
        CITE_MARKER.test((lead.value ?? "").trim());
      this.block(child, !cite);
      if (callout && child === first) {
        const head = this.segments.pop() ?? "";
        this.segments.push(head.replace(/^\[!(note|tip|warning)\]/i, ""));
      }
    }
  }

  note(definition: Node): string {
    return this.parts(definition.children ?? []);
  }

  private parts(nodes: readonly Node[]): string {
    return nodes
      .map((node) => {
        if (node.type === "code") return node.value ?? "";
        if (node.type === "definition" || node.type === "footnoteDefinition") return "";
        if (["paragraph", "heading", "tableCell", "html"].includes(node.type)) {
          return this.inline(node, true, true);
        }
        return this.parts(node.children ?? []);
      })
      .join(" ");
  }
}

/**
 * What a reader of the Markdown sees, taken from the parser's own tree and not from fromMarkdown.
 * With `numbered`, cited footnotes are numbers in the text and follow it, as inlineFootnotes does.
 */
export function visibleSource(source: string, numbered: boolean): Visible {
  const body = clean(source);
  const root = processor.parse(body) as Node;
  const witness = new Witness(body, root, numbered);
  witness.block(root);
  const notes = new Map<string, string>();
  const tail: string[] = [];
  const cited = [...witness.cited];
  for (const [id, definition] of witness.definitions) {
    if (!USABLE_FOOTNOTE.test(id)) continue;
    if (numbered && !cited.includes(id)) continue;
    const text = collapse(witness.note(definition));
    if (numbered) tail[cited.indexOf(id)] = `[${cited.indexOf(id) + 1}] ${text}`;
    else notes.set(id, text);
  }
  return {
    text: collapse([...witness.segments, ...tail].join(" ")),
    codeBlocks: witness.codeBlocks,
    links: witness.links,
    notes,
  };
}

function linksIn(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + linksIn(item), 0);
  if (value === null || typeof value !== "object") return 0;
  const own = (value as { type?: unknown }).type === "link" ? 1 : 0;
  return own + linksIn(Object.values(value));
}

/**
 * The same four measures, taken from a stored document and its stored notes.
 */
export function visibleStored(doc: Doc, notes: ReadonlyMap<string, readonly Inline[]>): Visible {
  const bare = JSON.parse(
    JSON.stringify(doc, (key, value) => {
      if (key === "caption") return undefined;
      return key === "alt" ? "" : value;
    }),
  ) as Doc;
  let codeBlocks = 0;
  for (const visit of walk(doc.blocks)) {
    if (visit.kind === "block" && visit.block.type === "code") codeBlocks += 1;
  }
  const texts = new Map<string, string>();
  for (const [key, content] of notes) {
    const single: Doc = {
      version: 1,
      blocks: [{ id: "n" as BlockId, type: "paragraph", content }],
    };
    texts.set(key, collapse(plainText(single)));
  }
  return {
    text: collapse(plainText(bare)),
    codeBlocks,
    links: linksIn(doc.blocks) + linksIn([...notes.values()]),
    notes: texts,
  };
}

/**
 * Names what differs between the two, in counts only, so no text reaches a log.
 */
export function differences(
  source: Visible,
  stored: Visible,
  renamed: ReadonlyMap<string, string> = new Map(),
): string[] {
  const found: string[] = [];
  if (source.text !== stored.text) {
    let at = 0;
    while (source.text[at] === stored.text[at]) at += 1;
    found.push(
      `visible text differs from character ${at} (source has ${source.text.length}, stored ${stored.text.length})`,
    );
  }
  for (const measure of ["codeBlocks", "links"] as const) {
    if (source[measure] !== stored[measure]) {
      found.push(`${measure}: source has ${source[measure]}, stored ${stored[measure]}`);
    }
  }
  for (const [id, text] of source.notes) {
    const kept = stored.notes.get(renamed.get(id) ?? id);
    if (kept !== text) found.push(`note "${id}" was not stored with its text`);
  }
  return found;
}
