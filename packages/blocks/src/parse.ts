import type { Align, Block, BlockId, Doc, Inline, ListItem, Mark, TaskItem } from "./model";

export const MAX_TEXT_CHARS = 200_000;
export const MAX_BLOCKS = 5_000;
export const MAX_ITEMS = 5_000;
export const MAX_TABLE_CELLS = 5_000;
export const MAX_DEPTH = 6;
export const MAX_PROBLEMS = 100;

export type Problem = { readonly path: string; readonly reason: string };
export type ParseResult =
  | { readonly ok: true; readonly doc: Doc }
  | { readonly ok: false; readonly problems: readonly Problem[] };

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const VIDEO_ID = /^[A-Za-z0-9_-]{1,64}$/;
const LANGUAGE = /^[A-Za-z0-9_+-]+$/;
const LEVELS = [2, 3, 4, 5, 6] as const;
const MARKS: readonly Mark[] = ["bold", "italic", "strike", "code"];
const ALIGNS: readonly Align[] = ["left", "center", "right", null];
const SITE_BASE = "https://site.invalid";
const ANCHOR_HREF = /^#[\p{L}\p{N}-]{1,100}$/u;
const MAX_KEY_IN_PATH = 40;

type Fields = Record<string, unknown>;
type Body<T extends Block["type"]> = Omit<Extract<Block, { type: T }>, "id" | "type">;

class Halt extends Error {}

/** One parse run: the problems found and how much of each limit is used. */
class Run {
  readonly problems: Problem[] = [];
  private readonly ids = new Set<string>();
  private chars = 0;
  private blocks = 0;
  private items = 0;
  private cells = 0;

  report(path: string, reason: string): void {
    this.problems.push({ path, reason });
    if (this.problems.length >= MAX_PROBLEMS) throw new Halt();
  }

  private stop(path: string, reason: string): never {
    this.problems.push({ path, reason });
    throw new Halt();
  }

  private spend(length: number, path: string): void {
    this.chars += length;
    if (this.chars > MAX_TEXT_CHARS) {
      this.stop(path, `passes ${MAX_TEXT_CHARS} characters of text in total`);
    }
  }

  private list(value: unknown, path: string): unknown[] {
    if (Array.isArray(value)) return value;
    this.report(path, "must be a list");
    return [];
  }

  private each<T>(values: unknown[], path: string, parse: (value: unknown, at: string) => T): T[] {
    return Array.from(values, (value, index) => parse(value, `${path}[${index}]`));
  }

  private object(value: unknown, path: string): Fields | undefined {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return value as Fields;
    }
    this.report(path, "must be an object");
    return undefined;
  }

  private known(fields: Fields, path: string, keys: readonly string[]): void {
    for (const key of Object.keys(fields)) {
      if (keys.includes(key)) continue;
      const name = key.slice(0, MAX_KEY_IN_PATH);
      this.report(path === "" ? name : `${path}.${name}`, "is an unknown key");
    }
  }

  private string(value: unknown, path: string): string {
    if (typeof value !== "string") {
      this.report(path, "must be a string");
      return "";
    }
    this.spend(value.length, path);
    if (!value.isWellFormed() || value.includes("\u0000")) {
      this.report(path, "must be well-formed Unicode without null characters");
    }
    return value;
  }

  private filled(value: unknown, path: string): string {
    if (value === "") this.report(path, "must not be empty");
    return this.string(value, path);
  }

  private optional<K extends string>(fields: Fields, key: K, path: string): { [P in K]?: string } {
    if (!Object.hasOwn(fields, key) || fields[key] === undefined) return {};
    return { [key]: this.string(fields[key], `${path}.${key}`) } as { [P in K]?: string };
  }

  private matching(value: unknown, path: string, pattern: RegExp, reason: string): string {
    if (typeof value === "string" && pattern.test(value)) return value;
    this.report(path, reason);
    return "";
  }

  private id(value: unknown, path: string): string {
    return this.matching(value, path, ID, "must be an id of letters, digits, _ or -");
  }

  private oneOf<T>(value: unknown, path: string, allowed: readonly T[], reason: string): T {
    const found = allowed.find((item) => item === value);
    if (found !== undefined) return found;
    this.report(path, reason);
    return allowed[0] as T;
  }

  private href(value: unknown, path: string): string {
    const href = this.string(value, path);
    if (!isSafeHref(href)) {
      this.report(
        path,
        "must be an http, https or mailto URL, a site path or a #anchor, without credentials",
      );
    }
    return href;
  }

  private marks(value: unknown, path: string): Mark[] {
    const list = this.list(value, path);
    if (list.length > MARKS.length || new Set(list).size !== list.length) {
      this.report(path, "must not repeat a mark");
      return [];
    }
    return this.each(list, path, (mark, at) =>
      this.oneOf(mark, at, MARKS, `must be one of ${MARKS.join(", ")}`),
    );
  }

  private content(value: unknown, path: string, inLink = false): Inline[] {
    const list = this.list(value, path);
    if (list.length > MAX_TEXT_CHARS) {
      this.stop(path, `passes ${MAX_TEXT_CHARS} characters of text in total`);
    }
    return this.each(list, path, (item, at) => this.inline(item, at, inLink));
  }

  private inline(value: unknown, path: string, inLink: boolean): Inline {
    const dropped: Inline = { type: "break" };
    const fields = this.object(value, path);
    if (fields === undefined) return dropped;
    switch (fields.type) {
      case "text": {
        this.known(fields, path, ["type", "text", "marks"]);
        const text = this.filled(fields.text, `${path}.text`);
        if (fields.marks === undefined) return { type: "text", text };
        return { type: "text", text, marks: this.marks(fields.marks, `${path}.marks`) };
      }
      case "link":
        if (inLink) {
          this.report(`${path}.type`, "must not put a link inside a link");
          return dropped;
        }
        this.known(fields, path, ["type", "href", "content"]);
        return {
          type: "link",
          href: this.href(fields.href, `${path}.href`),
          content: this.content(fields.content, `${path}.content`, true),
        };
      case "note":
        this.known(fields, path, ["type", "noteId"]);
        this.spend(1, path);
        return { type: "note", noteId: this.id(fields.noteId, `${path}.noteId`) };
      case "break":
        this.known(fields, path, ["type"]);
        this.spend(1, path);
        return dropped;
      default:
        this.report(`${path}.type`, "is not a known inline type");
        return dropped;
    }
  }

  blockList(value: unknown, path: string, depth: number): Block[] {
    const list = this.list(value, path);
    if (list.length === 0) return [];
    if (depth > MAX_DEPTH) this.stop(path, `nests deeper than ${MAX_DEPTH} levels`);
    this.blocks += list.length;
    if (this.blocks > MAX_BLOCKS) this.stop(path, `passes ${MAX_BLOCKS} blocks in total`);
    return this.each(list, path, (item, at) => this.block(item, at, depth)).filter(
      (block) => block !== undefined,
    );
  }

  private block(value: unknown, path: string, depth: number): Block | undefined {
    const fields = this.object(value, path);
    if (fields === undefined) return undefined;
    const type = fields.type;
    if (typeof type !== "string" || !Object.hasOwn(this.shapes, type)) {
      this.report(`${path}.type`, "is not a known block type");
      return undefined;
    }
    const shape = this.shapes[type as Block["type"]];
    this.known(fields, path, ["id", "type", ...shape.keys]);
    const id = this.id(fields.id, `${path}.id`);
    if (this.ids.has(id)) this.report(`${path}.id`, "is already used by another block");
    if (id !== "") this.ids.add(id);
    return { id: id as BlockId, type, ...shape.read(fields, path, depth) } as Block;
  }

  private listItems<T>(
    value: unknown,
    path: string,
    parse: (fields: Fields, at: string) => T,
  ): T[] {
    const list = this.list(value, path);
    this.items += list.length;
    if (this.items > MAX_ITEMS) this.stop(path, `passes ${MAX_ITEMS} items in total`);
    return this.each(list, path, (item, at) => parse(this.object(item, at) ?? {}, at));
  }

  private listItem(fields: Fields, path: string, depth: number): ListItem {
    this.known(fields, path, ["content", "children"]);
    return {
      content: this.content(fields.content, `${path}.content`),
      children: this.blockList(fields.children, `${path}.children`, depth + 1),
    };
  }

  private taskItem(fields: Fields, path: string): TaskItem {
    this.known(fields, path, ["checked", "content"]);
    if (typeof fields.checked !== "boolean") {
      this.report(`${path}.checked`, "must be true or false");
    }
    return {
      checked: fields.checked === true,
      content: this.content(fields.content, `${path}.content`),
    };
  }

  private cellBudget(count: number, path: string): void {
    this.cells += count;
    if (this.cells > MAX_TABLE_CELLS) {
      this.stop(path, `passes ${MAX_TABLE_CELLS} table cells in total`);
    }
  }

  private row(value: unknown, path: string, width: number): Inline[][] {
    const cells = this.list(value, path);
    if (cells.length !== width) {
      this.report(path, "must have as many cells as the header");
      return [];
    }
    return this.each(cells, path, (cell, at) => this.content(cell, at));
  }

  private table(fields: Fields, path: string): Body<"table"> {
    const header = this.list(fields.header, `${path}.header`);
    const rows = this.list(fields.rows, `${path}.rows`);
    const align = this.list(fields.align, `${path}.align`);
    const width = header.length;
    if (width === 0) this.report(`${path}.header`, "must hold at least one cell");
    this.cellBudget(width, `${path}.header`);
    this.cellBudget(width * rows.length, `${path}.rows`);
    if (align.length !== width) {
      this.report(`${path}.align`, "must have one entry per header cell");
    }
    return {
      align:
        align.length === width
          ? this.each(align, `${path}.align`, (item, at) =>
              this.oneOf(item, at, ALIGNS, "must be left, center, right or null"),
            )
          : [],
      header: this.row(header, `${path}.header`, width),
      rows:
        width === 0 ? [] : this.each(rows, `${path}.rows`, (row, at) => this.row(row, at, width)),
    };
  }

  private readonly shapes: {
    readonly [T in Block["type"]]: {
      readonly keys: readonly string[];
      readonly read: (fields: Fields, path: string, depth: number) => Body<T>;
    };
  } = {
    heading: {
      keys: ["level", "content"],
      read: (f, path) => ({
        level: this.oneOf(f.level, `${path}.level`, LEVELS, "must be a level from 2 to 6"),
        content: this.content(f.content, `${path}.content`),
      }),
    },
    paragraph: {
      keys: ["content"],
      read: (f, path) => ({ content: this.content(f.content, `${path}.content`) }),
    },
    list: {
      keys: ["style", "items"],
      read: (f, path, depth) => ({
        style: this.oneOf(
          f.style,
          `${path}.style`,
          ["bullet", "number"] as const,
          "must be bullet or number",
        ),
        items: this.listItems(f.items, `${path}.items`, (item, at) =>
          this.listItem(item, at, depth),
        ),
      }),
    },
    tasks: {
      keys: ["items"],
      read: (f, path) => ({
        items: this.listItems(f.items, `${path}.items`, (item, at) => this.taskItem(item, at)),
      }),
    },
    quote: {
      keys: ["children", "cite"],
      read: (f, path, depth) => ({
        children: this.blockList(f.children, `${path}.children`, depth + 1),
        ...this.optional(f, "cite", path),
      }),
    },
    callout: {
      keys: ["tone", "children"],
      read: (f, path, depth) => ({
        tone: this.oneOf(
          f.tone,
          `${path}.tone`,
          ["note", "tip", "warning"] as const,
          "must be note, tip or warning",
        ),
        children: this.blockList(f.children, `${path}.children`, depth + 1),
      }),
    },
    code: {
      keys: ["language", "code", "caption"],
      read: (f, path) => {
        const at = `${path}.language`;
        const reason = "must be null or a language name";
        return {
          language:
            f.language === null
              ? null
              : this.matching(this.string(f.language, at), at, LANGUAGE, reason),
          code: this.string(f.code, `${path}.code`),
          ...this.optional(f, "caption", path),
        };
      },
    },
    image: {
      keys: ["assetId", "alt", "caption", "size"],
      read: (f, path) => ({
        assetId: this.id(f.assetId, `${path}.assetId`),
        alt: this.string(Object.hasOwn(f, "alt") ? f.alt : undefined, `${path}.alt`),
        ...this.optional(f, "caption", path),
        size: this.oneOf(f.size, `${path}.size`, ["text", "wide"] as const, "must be text or wide"),
      }),
    },
    table: {
      keys: ["align", "header", "rows"],
      read: (f, path) => this.table(f, path),
    },
    embed: {
      keys: ["provider", "videoId", "title"],
      read: (f, path) => ({
        provider: this.oneOf(
          f.provider,
          `${path}.provider`,
          ["youtube", "vimeo"] as const,
          "must be youtube or vimeo",
        ),
        videoId: this.matching(f.videoId, `${path}.videoId`, VIDEO_ID, "must be a plain video id"),
        title: this.filled(f.title, `${path}.title`),
      }),
    },
    divider: { keys: [], read: () => ({}) },
  };

  doc(value: unknown): Doc {
    const fields = this.object(value, "");
    if (fields === undefined) return { version: 1, blocks: [] };
    this.known(fields, "", ["version", "blocks"]);
    if (fields.version !== 1) this.report("version", "must be 1");
    return { version: 1, blocks: this.blockList(fields.blocks, "blocks", 1) };
  }
}

/** Whether a document may link there: a web or mail address, a site path or a heading here. */
export function isSafeHref(href: string): boolean {
  if (/[\p{Cc}\\]/u.test(href)) return false;
  if (href.startsWith("#")) return ANCHOR_HREF.test(href);
  if (href.startsWith("/")) {
    return !href.startsWith("//") && URL.parse(href, SITE_BASE)?.origin === SITE_BASE;
  }
  if (!/^(https?:\/\/|mailto:)/i.test(href)) return false;
  const url = URL.parse(href);
  return url !== null && url.username === "" && url.password === "";
}

/**
 * The only way to get a Doc. Checks an untrusted value and returns a fresh
 * copy of it, or the path and reason of what is wrong with it.
 */
export function parseDoc(value: unknown): ParseResult {
  const run = new Run();
  try {
    const doc = run.doc(value);
    if (run.problems.length === 0) return { ok: true, doc };
  } catch (error) {
    if (!(error instanceof Halt)) throw error;
  }
  return { ok: false, problems: run.problems };
}
