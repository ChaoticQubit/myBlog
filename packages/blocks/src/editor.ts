import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Notes } from "./from-markdown";
import { type Block, type Doc, type Inline, type Mark, walk } from "./model";
import { MAX_PROBLEMS, type Problem, parseDoc } from "./parse";

export const MAX_EDITOR_DEPTH = 100;
export const MAX_EDITOR_VALUES = 5_000_000;

export type EditorMark = { type: string; attrs?: Record<string, unknown> };

export type EditorNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: EditorNode[];
  marks?: EditorMark[];
  text?: string;
};

export type EditorJson = { type: "doc"; content: EditorNode[] };

export type EditorResult =
  | { readonly ok: true; readonly doc: Doc; readonly notes: Notes }
  | { readonly ok: false; readonly problems: readonly Problem[] };

const MARK_RANK: readonly Mark[] = ["bold", "italic", "strike", "code"];

function mergeRuns(content: readonly Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const inline of content) {
    if (inline.type !== "text") {
      out.push(inline);
      continue;
    }
    const marks = MARK_RANK.filter((mark) => inline.marks?.includes(mark));
    const last = out.at(-1);
    const joins = last?.type === "text" && (last.marks ?? []).join() === marks.join();
    const text = joins ? last.text + inline.text : inline.text;
    const run: Inline = marks.length === 0 ? { type: "text", text } : { type: "text", text, marks };
    if (joins) out[out.length - 1] = run;
    else out.push(run);
  }
  return out;
}

function canonicalInlines(content: readonly Inline[]): Inline[] {
  const out: Inline[] = [];
  let open: { href: string; content: Inline[] } | undefined;
  const close = () => {
    if (open) out.push({ type: "link", href: open.href, content: mergeRuns(open.content) });
    open = undefined;
  };
  for (const inline of content) {
    if (inline.type !== "link") {
      close();
      out.push(inline);
      continue;
    }
    if (inline.content.length === 0) continue;
    if (open?.href !== inline.href) {
      close();
      open = { href: inline.href, content: [] };
    }
    for (const child of inline.content) open.content.push(child);
  }
  close();
  return mergeRuns(out);
}

function canonicalBlock(block: Block): Block {
  const run = canonicalInlines;
  switch (block.type) {
    case "heading":
    case "paragraph":
      return { ...block, content: run(block.content) };
    case "list":
      return {
        ...block,
        items: block.items.map((item) => ({
          content: run(item.content),
          children: item.children.map(canonicalBlock),
        })),
      };
    case "tasks":
      return {
        ...block,
        items: block.items.map((item) => ({ ...item, content: run(item.content) })),
      };
    case "quote":
    case "callout":
      return { ...block, children: block.children.map(canonicalBlock) };
    case "table":
      return { ...block, header: block.header.map(run), rows: block.rows.map((r) => r.map(run)) };
    case "code":
    case "image":
    case "embed":
    case "divider":
      return block;
    default:
      return assert.fail(`unknown block type ${(block satisfies never as Block).type}`);
  }
}

function cited(content: readonly Inline[]): string[] {
  return content.flatMap((inline) => {
    if (inline.type === "note") return [inline.noteId];
    return inline.type === "link" ? cited(inline.content) : [];
  });
}

function citedByBlocks(doc: Doc): Set<string> {
  const ids = new Set<string>();
  for (const visit of walk(doc.blocks)) {
    if (visit.kind !== "inline") continue;
    for (const id of cited(visit.content)) ids.add(id);
  }
  return ids;
}

/**
 * The form a document has after a trip through the editor: equal neighbouring
 * runs and links joined, marks in one order, empty links and uncited notes gone.
 */
export function canonical(doc: Doc, notes: Notes): { doc: Doc; notes: Notes } {
  const out: Doc = { version: 1, blocks: doc.blocks.map(canonicalBlock) };
  const kept = new Map<string, readonly Inline[]>();
  const queue = [...citedByBlocks(out)];
  for (const id of queue) {
    const content = notes.get(id);
    if (content === undefined || kept.has(id)) continue;
    const run = canonicalInlines(content);
    kept.set(id, run);
    queue.push(...cited(run));
  }
  return { doc: out, notes: kept };
}

function node(type: string, attrs?: Record<string, unknown>, content?: EditorNode[]): EditorNode {
  return {
    type,
    ...(attrs ? { attrs } : {}),
    ...(content && content.length > 0 ? { content } : {}),
  };
}

/**
 * The editor JSON of a document. A note reference carries its note's text, so
 * copying or deleting the reference copies or deletes the note. A reference
 * inside a note carries text only when no other place already does.
 */
export function toEditor(doc: Doc, notes: Notes): EditorJson {
  const source = canonical(doc, notes);
  const carried = citedByBlocks(source.doc);
  const texts = new Map<string, EditorNode[] | null>();

  const textOf = (id: string): EditorNode[] | null => {
    const known = texts.get(id);
    if (known !== undefined) return known;
    const content = source.notes.get(id);
    const made = content === undefined ? null : inlines(content, true);
    texts.set(id, made);
    return made;
  };

  const inline = (value: Inline, nested: boolean, marks: EditorMark[]): EditorNode[] => {
    const marked = (made: EditorNode, own: EditorMark[] = []): EditorNode[] => {
      const all = [...marks, ...own];
      return [all.length > 0 ? { ...made, marks: all } : made];
    };
    switch (value.type) {
      case "text":
        return marked(
          { type: "text", text: value.text },
          (value.marks ?? []).map((type) => ({ type })),
        );
      case "link": {
        const link = { type: "link", attrs: { href: value.href } };
        return value.content.flatMap((child) => inline(child, nested, [link]));
      }
      case "note": {
        const first = !carried.has(value.noteId);
        if (nested) carried.add(value.noteId);
        const content = !nested || first ? textOf(value.noteId) : null;
        return marked(node("note", { noteId: value.noteId, content }));
      }
      case "break":
        return marked({ type: "hardBreak" });
      default:
        return assert.fail(`unknown inline type ${(value satisfies never as Inline).type}`);
    }
  };

  const inlines = (content: readonly Inline[], nested = false): EditorNode[] =>
    content.flatMap((value) => inline(value, nested, []));

  const lead = (content: readonly Inline[]) => node("paragraph", { id: null }, inlines(content));

  const block = (value: Block): EditorNode => {
    const { id } = value;
    switch (value.type) {
      case "heading":
        return node("heading", { id, level: value.level }, inlines(value.content));
      case "paragraph":
        return node("paragraph", { id }, inlines(value.content));
      case "list":
        return node(
          value.style === "bullet" ? "bulletList" : "orderedList",
          { id },
          value.items.map((item) =>
            node("listItem", undefined, [lead(item.content), ...item.children.map(block)]),
          ),
        );
      case "tasks":
        return node(
          "taskList",
          { id },
          value.items.map((item) =>
            node("taskItem", { checked: item.checked }, [lead(item.content)]),
          ),
        );
      case "quote":
        return node("blockquote", { id, cite: value.cite ?? null }, value.children.map(block));
      case "callout":
        return node("callout", { id, tone: value.tone }, value.children.map(block));
      case "code": {
        const attrs = { id, language: value.language, caption: value.caption ?? null };
        const code = value.code === "" ? [] : [{ type: "text", text: value.code }];
        return node("codeBlock", attrs, code);
      }
      case "image": {
        const { assetId, alt, caption = null, size } = value;
        return node("image", { id, assetId, alt, caption, size });
      }
      case "table": {
        const row = (cells: readonly (readonly Inline[])[], type: string) =>
          node(
            "tableRow",
            undefined,
            cells.map((content, column) => {
              const align = value.align[column] ?? null;
              const attrs = { colspan: 1, rowspan: 1, colwidth: null, align };
              return node(type, attrs, [lead(content)]);
            }),
          );
        return node("table", { id }, [
          row(value.header, "tableHeader"),
          ...value.rows.map((cells) => row(cells, "tableCell")),
        ]);
      }
      case "embed": {
        const { provider, videoId, title } = value;
        return node("embed", { id, provider, videoId, title });
      }
      case "divider":
        return node("horizontalRule", { id });
      default:
        return assert.fail(`unknown block type ${(value satisfies never as Block).type}`);
    }
  };

  return { type: "doc", content: source.doc.blocks.map(block) };
}

type Fields = Record<string, unknown>;

type Read = {
  type: unknown;
  attrs: Fields;
  content: unknown[];
  marks: unknown[];
  text: unknown;
};

const BLOCK_ATTRS: Readonly<Record<string, readonly string[]>> = {
  paragraph: ["id"],
  heading: ["id", "level"],
  bulletList: ["id"],
  orderedList: ["id"],
  taskList: ["id"],
  blockquote: ["id", "cite"],
  callout: ["id", "tone"],
  codeBlock: ["id", "language", "caption"],
  image: ["id", "assetId", "alt", "caption", "size"],
  table: ["id"],
  embed: ["id", "provider", "videoId", "title"],
  horizontalRule: ["id"],
};
const LEAVES = ["image", "embed", "horizontalRule", "hardBreak", "note"];
const CELL_ATTRS = ["colspan", "rowspan", "colwidth", "align"];

class Halt extends Error {}

/** One read of untrusted editor JSON: its problems, block ids and notes. */
class Reading {
  readonly problems: Problem[] = [];
  readonly notes = new Map<string, readonly Inline[]>();
  private readonly ids = new Set<string>();
  private readonly variants = new Map<string, string>();

  report(path: string, reason: string): void {
    this.problems.push({ path, reason });
    if (this.problems.length >= MAX_PROBLEMS) throw new Halt();
  }

  private fields(value: unknown, path: string, keys: readonly string[]): Fields {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      this.report(path, "must be an object");
      return {};
    }
    for (const key of Object.keys(value)) {
      if (keys.includes(key)) continue;
      const name = key.slice(0, 40);
      this.report(path === "" ? name : `${path}.${name}`, "is an unknown key");
    }
    return value as Fields;
  }

  private list(value: unknown, path: string): unknown[] {
    if (value === undefined) return [];
    if (Array.isArray(value)) return value;
    this.report(path, "must be a list");
    return [];
  }

  private node(value: unknown, path: string, keys: readonly string[]): Read {
    const type = (value as Fields | null)?.type;
    const fields = this.fields(value, path, ["type", ...keys]);
    const content = this.list(fields.content, `${path}.content`);
    return {
      type,
      attrs: (fields.attrs ?? {}) as Fields,
      content,
      marks: this.list(fields.marks, `${path}.marks`),
      text: fields.text,
    };
  }

  private attrs(read: Read, path: string, keys: readonly string[]): Fields {
    return this.fields(read.attrs, `${path}.attrs`, keys);
  }

  private blockId(value: unknown): unknown {
    const missing = value === null || value === undefined;
    if (!missing && typeof value !== "string") return value;
    if (typeof value === "string" && !this.ids.has(value)) {
      this.ids.add(value);
      return value;
    }
    let made = mint("b");
    while (this.ids.has(made)) made = mint("b");
    this.ids.add(made);
    return made;
  }

  blocks(values: unknown[], path: string, from = 0): unknown[] {
    return values.slice(from).map((value, i) => this.block(value, `${path}[${i + from}]`));
  }

  private block(value: unknown, path: string): unknown {
    const type = (value as Fields | null)?.type;
    if (typeof type !== "string" || !Object.hasOwn(BLOCK_ATTRS, type)) {
      this.report(`${path}.type`, "is not a known block");
      return undefined;
    }
    const read = this.node(value, path, ["attrs", "content"]);
    const attrs = this.attrs(read, path, BLOCK_ATTRS[type] ?? []);
    const id = this.blockId(attrs.id);
    const at = `${path}.content`;
    if (LEAVES.includes(type) && read.content.length > 0) this.report(at, "must be empty");
    const optional = (key: string) =>
      attrs[key] === null || attrs[key] === undefined ? {} : { [key]: attrs[key] };
    switch (type) {
      case "paragraph":
        return { id, type, content: this.inlines(read.content, at) };
      case "heading":
        return { id, type, level: attrs.level, content: this.inlines(read.content, at) };
      case "bulletList":
      case "orderedList":
        return {
          id,
          type: "list",
          style: type === "bulletList" ? "bullet" : "number",
          items: read.content.map((item, i) => this.listItem(item, `${at}[${i}]`)),
        };
      case "taskList":
        return {
          id,
          type: "tasks",
          items: read.content.map((item, i) => this.taskItem(item, `${at}[${i}]`)),
        };
      case "blockquote": {
        const children = this.blocks(read.content, at);
        return { id, type: "quote", children, ...optional("cite") };
      }
      case "callout":
        return { id, type, tone: attrs.tone, children: this.blocks(read.content, at) };
      case "codeBlock":
        return {
          id,
          type: "code",
          language: attrs.language ?? null,
          code: this.code(read.content, at),
          ...optional("caption"),
        };
      case "image": {
        const { assetId, alt, size } = attrs;
        return { id, type, assetId, alt, size, ...optional("caption") };
      }
      case "table":
        return { id, type, ...this.table(read.content, at) };
      case "embed": {
        const { provider, videoId, title } = attrs;
        return { id, type, provider, videoId, title };
      }
      case "horizontalRule":
        return { id, type: "divider" };
      default:
        return assert.fail(`no reader for the block ${type}`);
    }
  }

  private child(value: unknown, path: string, type: string, attrs: readonly string[]): Read {
    const read = this.node(value, path, ["attrs", "content"]);
    if (read.type !== type) this.report(`${path}.type`, `must be ${type}`);
    this.attrs(read, path, attrs);
    return read;
  }

  private lead(value: unknown, path: string): Inline[] {
    if ((value as Fields | undefined)?.type !== "paragraph") {
      this.report(path, "must be a paragraph");
      return [];
    }
    const read = this.child(value, path, "paragraph", ["id"]);
    return this.inlines(read.content, `${path}.content`);
  }

  private only(values: unknown[], path: string): Inline[] {
    if (values.length === 1) return this.lead(values[0], `${path}[0]`);
    this.report(path, "must be one paragraph");
    return [];
  }

  private listItem(value: unknown, path: string): unknown {
    const read = this.child(value, path, "listItem", []);
    const at = `${path}.content`;
    return {
      content: this.lead(read.content[0], `${at}[0]`),
      children: this.blocks(read.content, at, 1),
    };
  }

  private taskItem(value: unknown, path: string): unknown {
    const read = this.child(value, path, "taskItem", ["checked"]);
    return { checked: read.attrs.checked, content: this.only(read.content, `${path}.content`) };
  }

  private table(rows: unknown[], path: string): Fields {
    const align: unknown[] = [];
    const cells = rows.map((row, r) => {
      const type = r === 0 ? "tableHeader" : "tableCell";
      const at = `${path}[${r}]`;
      return this.child(row, at, "tableRow", []).content.map((cell, c) => {
        const where = `${at}.content[${c}]`;
        const read = this.child(cell, where, type, CELL_ATTRS);
        const { colspan = 1, rowspan = 1, colwidth = null, align: own = null } = read.attrs;
        if (colspan !== 1) this.report(`${where}.attrs.colspan`, "must be 1");
        if (rowspan !== 1) this.report(`${where}.attrs.rowspan`, "must be 1");
        if (colwidth !== null) this.report(`${where}.attrs.colwidth`, "must be null");
        if (r === 0) align.push(own);
        else if (c < align.length && own !== align[c]) {
          this.report(`${where}.attrs.align`, "must match the header of its column");
        }
        return this.only(read.content, `${where}.content`);
      });
    });
    return { align, header: cells[0] ?? [], rows: cells.slice(1) };
  }

  private code(values: unknown[], path: string): string {
    return values
      .map((value, i) => {
        const at = `${path}[${i}]`;
        const read = this.node(value, at, ["text"]);
        if (read.type !== "text") this.report(`${at}.type`, "must be text");
        return this.string(read.text, `${at}.text`);
      })
      .join("");
  }

  private string(value: unknown, path: string): string {
    if (typeof value === "string" && value !== "") return value;
    this.report(path, "must be a non-empty string");
    return "";
  }

  private marks(values: unknown[], path: string): { marks: Mark[]; href?: string } {
    const marks: Mark[] = [];
    const seen = new Set<unknown>();
    let href: string | undefined;
    values.forEach((value, i) => {
      const at = `${path}[${i}]`;
      const fields = this.fields(value, at, ["type", "attrs"]);
      const link = fields.type === "link";
      const attrs = this.fields(fields.attrs ?? {}, `${at}.attrs`, link ? ["href"] : []);
      if (seen.has(fields.type)) this.report(at, "repeats a mark");
      seen.add(fields.type);
      const mark = MARK_RANK.find((known) => known === fields.type);
      if (mark) marks.push(mark);
      else if (link) href = this.string(attrs.href, `${at}.attrs.href`);
      else this.report(`${at}.type`, "is not a known mark");
    });
    return { marks, ...(href === undefined ? {} : { href }) };
  }

  private inlines(values: unknown[], path: string): Inline[] {
    const made: Inline[] = [];
    values.forEach((value, i) => {
      const at = `${path}[${i}]`;
      const type = (value as Fields | null)?.type;
      if (type !== "text" && type !== "hardBreak" && type !== "note") {
        this.report(`${at}.type`, "is not a known inline");
        return;
      }
      const keys = { text: ["text"], hardBreak: [], note: ["attrs"] }[type];
      const read = this.node(value, at, [...keys, "marks"]);
      const { marks, href } = this.marks(read.marks, `${at}.marks`);
      if (type !== "text" && marks.length > 0) {
        this.report(`${at}.marks`, "may hold only a link on a note or a line break");
      }
      let inline: Inline;
      if (type === "note") inline = { type: "note", noteId: this.note(read, at) };
      else if (type === "hardBreak") inline = { type: "break" };
      else {
        const text = this.string(read.text, `${at}.text`);
        inline = { type: "text", text, ...(marks.length > 0 ? { marks } : {}) };
      }
      made.push(href === undefined ? inline : { type: "link", href, content: [inline] });
    });
    return canonicalInlines(made);
  }

  private note(read: Read, path: string): string {
    const attrs = this.attrs(read, path, ["noteId", "content"]);
    const given = attrs.noteId ?? null;
    if (given !== null && (typeof given !== "string" || given === "")) {
      this.report(`${path}.attrs.noteId`, "must be an id or null");
      return "";
    }
    if (attrs.content === null || attrs.content === undefined) {
      if (given === null) this.report(`${path}.attrs.content`, "a new note needs its text");
      return given ?? "";
    }
    const at = `${path}.attrs.content`;
    const content = this.inlines(this.list(attrs.content, at), at);
    const key = given === null ? undefined : JSON.stringify([given, content]);
    const known = key === undefined ? undefined : this.variants.get(key);
    if (known !== undefined) return known;
    let id = given ?? mint("n");
    while (this.notes.has(id)) id = mint("n");
    this.notes.set(id, content);
    if (key !== undefined) this.variants.set(key, id);
    return id;
  }
}

function mint(prefix: "b" | "n"): string {
  return `${prefix}${randomUUID().slice(-12)}`;
}

function oversize(json: unknown): Problem | undefined {
  let values = 0;
  const full = { path: "", reason: `holds more than ${MAX_EDITOR_VALUES} values` };
  const visit = (value: unknown, depth: number): Problem | undefined => {
    if (typeof value !== "object" || value === null) return undefined;
    if (depth > MAX_EDITOR_DEPTH) {
      return { path: "", reason: `nests deeper than ${MAX_EDITOR_DEPTH} values` };
    }
    const list = Array.isArray(value);
    if (list) values += value.length;
    if (values > MAX_EDITOR_VALUES) return full;
    for (const key in value) {
      if (!list && ++values > MAX_EDITOR_VALUES) return full;
      const found = visit((value as Fields)[key], depth + 1);
      if (!found) continue;
      if (found === full) return found;
      const step = list ? `[${key}]` : `.${key.slice(0, 40)}`;
      return { ...found, path: `${step}${found.path}` };
    }
    return undefined;
  };
  const found = visit(json, 0);
  return found && { ...found, path: found.path.replace(/^\./, "") };
}

function parseNotes(notes: Notes): readonly Problem[] {
  const ids = [...notes.keys()];
  const result = parseDoc({
    version: 1,
    blocks: [...notes.values()].map((content, i) => ({
      id: `n${i}`,
      type: "paragraph",
      content,
    })),
  });
  if (result.ok) return [];
  return result.problems.map(({ path, reason }) => ({
    path: path.replace(/^blocks(\[(\d+)\])?/, (_, part, i) =>
      part ? `notes.${ids[Number(i)]?.slice(0, 100)}` : "notes",
    ),
    reason,
  }));
}

/**
 * The document and notes an editor holds, from untrusted JSON. Mints the ids
 * that are missing or repeated and ends in parseDoc. Anything a Doc cannot
 * hold is refused with its path, never dropped.
 */
export function fromEditor(json: unknown): EditorResult {
  const large = oversize(json);
  if (large) return { ok: false, problems: [large] };
  const reading = new Reading();
  let blocks: unknown[] = [];
  try {
    if (typeof json !== "object" || json === null || Array.isArray(json)) {
      reading.report("", "must be an object");
    } else {
      const root = json as Fields;
      if (root.type !== "doc") reading.report("type", "must be doc");
      for (const key of Object.keys(root)) {
        if (key === "type" || key === "content") continue;
        reading.report(key.slice(0, 40), "is an unknown key");
      }
      const content = root.content ?? [];
      if (Array.isArray(content)) blocks = reading.blocks(content, "content");
      else reading.report("content", "must be a list");
    }
  } catch (error) {
    if (!(error instanceof Halt)) throw error;
  }
  if (reading.problems.length > 0) return { ok: false, problems: reading.problems };
  const parsed = parseDoc({ version: 1, blocks });
  const problems = [...(parsed.ok ? [] : parsed.problems), ...parseNotes(reading.notes)];
  if (!parsed.ok || problems.length > 0) {
    return { ok: false, problems: problems.slice(0, MAX_PROBLEMS) };
  }
  return { ok: true, doc: parsed.doc, notes: reading.notes };
}
