import assert from "node:assert/strict";
import type { Notes } from "./from-markdown";
import { type Block, type Doc, type Inline, type ListItem, type Mark, walk } from "./model";

type Token =
  | { readonly kind: "raw"; readonly value: string }
  | { readonly kind: "open" | "close"; readonly value: string }
  | { readonly kind: "break" };

const SEPARATOR = "<x-sep/>";
const BREAK = "<x-br/>";
const DEFINITION_LIKE = /^\[(?:\\[\s\S]|[^\\\]])*\]:/;
const WRAPS: readonly (readonly [Mark, string])[] = [
  ["bold", "**"],
  ["italic", "_"],
  ["strike", "~~"],
];

const reference = (char: string) => `&#${char.codePointAt(0)};`;
/** A vertical tab is whitespace whose character reference reads back as U+FFFD, so it stays raw. */
const referenced = (run: string) =>
  Array.from(run, (char) => (char === "\v" ? char : reference(char))).join("");

function edges(line: string): string {
  return line.replace(/^\s+|\s+$/g, referenced);
}

function escapeText(value: string): string {
  return value
    .replace(/[\\`*_[\]<&~|]|!$/g, "\\$&")
    .replace(/(https?):/gi, "$1\\:")
    .replace(/(www)\./gi, "$1\\.")
    .replace(/(?<=[\w.+-])@(?=[\w.-])/g, "\\@")
    .replace(/[\n\r\f\ufeff]/g, reference);
}

function codeSpan(value: string, inTable: boolean): string {
  const text = value.replace(/\r\n|\r|\n/g, " ");
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const padded =
    text.startsWith("`") ||
    text.endsWith("`") ||
    (text.startsWith(" ") && text.endsWith(" ") && /[^ ]/.test(text));
  const inner = padded ? ` ${text} ` : text;
  return `${fence}${inTable ? inner.replaceAll("|", "\\|") : inner}${fence}`;
}

function destination(href: string, inTable: boolean): string {
  const written = /^[^\s()<>&\\|]+$/.test(href) ? href : `<${href.replace(/[<>&]/g, "\\$&")}>`;
  return inTable ? written.replaceAll("|", "\\|") : written;
}

function merged(content: readonly Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const inline of content) {
    const last = out.at(-1);
    if (inline.type === "text" && last?.type === "text") {
      const same = WRAPS.every(([m]) => has(last, m) === has(inline, m));
      if (same && has(last, "code") === has(inline, "code")) {
        out[out.length - 1] = { ...last, text: last.text + inline.text };
        continue;
      }
    }
    out.push(inline);
  }
  return out;
}

function has(inline: Inline, mark: Mark): boolean {
  return inline.type === "text" && (inline.marks?.includes(mark) ?? false);
}

type Place = { readonly table: boolean; readonly lines: boolean };

function leaves(content: readonly Inline[], place: Place, out: Token[]): void {
  for (const [index, inline] of content.entries()) {
    const previous = content[index - 1];
    switch (inline.type) {
      case "text": {
        if (has(inline, "code")) {
          out.push({ kind: "raw", value: codeSpan(inline.text, place.table) });
          break;
        }
        let value = escapeText(inline.text);
        if ((inline.marks?.length ?? 0) > 0) {
          value = edges(value);
          if (value.startsWith("\v")) value = `${SEPARATOR}${value}`;
          if (value.endsWith("\v")) value = `${value}${SEPARATOR}`;
        }
        if (previous?.type === "note" && /^[(:]/.test(value)) value = `\\${value}`;
        out.push({ kind: "raw", value });
        break;
      }
      case "link": {
        const inside = render(inline.content, { table: place.table, lines: false }).join("");
        const text = inside.startsWith("^") ? `\\${inside}` : inside;
        const value = `[${text}](${destination(inline.href, place.table)})`;
        out.push({ kind: "raw", value });
        break;
      }
      case "note":
        out.push({ kind: "raw", value: `[^${inline.noteId.toLowerCase()}]` });
        break;
      case "break": {
        const next = content[index + 1];
        const between = previous && next && previous.type !== "break" && next.type !== "break";
        out.push(place.lines && between ? { kind: "break" } : { kind: "raw", value: BREAK });
        break;
      }
      default:
        assert.fail(`unknown inline type ${(inline as { type: string }).type}`);
    }
  }
}

function wrapped(content: readonly Inline[], level: number, place: Place, out: Token[]): void {
  const wrap = WRAPS[level];
  if (!wrap) {
    leaves(content, place, out);
    return;
  }
  const [mark, delimiter] = wrap;
  let start = 0;
  while (start < content.length) {
    const marked = has(content[start] as Inline, mark);
    let end = start + 1;
    while (end < content.length && has(content[end] as Inline, mark) === marked) end += 1;
    if (marked) out.push({ kind: "open", value: delimiter });
    wrapped(content.slice(start, end), level + 1, place, out);
    if (marked) out.push({ kind: "close", value: delimiter });
    start = end;
  }
}

/** The parser reads UTF-16 units, so to it a surrogate pair is never punctuation. */
const isWord = (char: string) => char !== "" && (char.length > 1 || !/[\s\p{P}\p{S}]/u.test(char));
const firstChar = (text: string) => String.fromCodePoint(text.codePointAt(0) ?? 32).trim();
const lastChar = (text: string) => Array.from(text.slice(-2)).at(-1) ?? "";

/**
 * Joins the tokens into lines. A separator goes wherever a delimiter would
 * otherwise sit between a letter and punctuation and so not count.
 */
function joined(tokens: readonly Token[]): string[] {
  let out = "";
  for (const [index, token] of tokens.entries()) {
    if (token.kind === "break") out += "\n";
    else if (token.kind === "raw") out += token.value;
    else {
      const next = tokens[index + 1];
      const after = next === undefined || next.kind === "break" ? "" : firstChar(next.value);
      const before = lastChar(out);
      const intraword = token.value === "_";
      if (token.kind === "open") {
        if (isWord(before) && (intraword || !isWord(after))) out += SEPARATOR;
        out += token.value;
      } else {
        out += token.value;
        if (isWord(after) && (intraword || !isWord(before))) out += SEPARATOR;
      }
    }
  }
  return out.split("\n");
}

function startEscaped(line: string): string {
  return line
    .replace(/^[#>+\-=:]/, "\\$&")
    .replace(/^(\d{1,9})([.)])/, "$1\\$2")
    .replace(/^(\[\^[^\]]*\]):/, "$1\\:");
}

function render(content: readonly Inline[], place: Place): string[] {
  const tokens: Token[] = [];
  wrapped(merged(content), 0, place, tokens);
  return joined(tokens);
}

/** An inline run as the lines of a block, with nothing that would start a new block. */
function block(content: readonly Inline[], lines = true): string {
  const text = render(content, { table: false, lines })
    .map((line) => startEscaped(edges(line)))
    .join("\\\n");
  return DEFINITION_LIKE.test(text) ? `${SEPARATOR}${text}` : text;
}

const plain = (text: string) => edges(escapeText(text));
const quoted = (text: string) =>
  text.replace(/[&"`\\\t\n\r\f\ufeff]/g, (char) =>
    char === "&" ? "&amp;" : char === '"' ? "&quot;" : reference(char),
  );

function prefixed(text: string, first: string, rest: string): string {
  const parts = text.split(/(\r\n|\r|\n)/);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part;
      const prefix = i === 0 ? first : rest;
      return part === "" ? prefix.trimEnd() : prefix + part;
    })
    .join("");
}

function fenced(node: Extract<Block, { type: "code" }>): string {
  const longest = Math.max(2, ...(node.code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const caption = node.caption === undefined ? "" : `caption="${quoted(node.caption)}"`;
  const language = node.language ?? (caption === "" ? "" : ".");
  const info = caption === "" ? language : `${language} ${caption}`;
  if (node.code === "") return `${fence}${info}\n${fence}`;
  const end = node.code.endsWith("\r") ? "\r" : "\n";
  return `${fence}${info}\n${node.code}${end}${fence}`;
}

function table(node: Extract<Block, { type: "table" }>): string {
  const row = (cells: readonly (readonly Inline[])[]) =>
    `| ${cells.map((cell) => edges(render(cell, { table: true, lines: false }).join(""))).join(" | ")} |`;
  const rules = { left: ":---", center: ":---:", right: "---:" };
  const align = node.align.map((side) => (side === null ? "---" : rules[side]));
  return [row(node.header), `| ${align.join(" | ")} |`, ...node.rows.map(row)].join("\n");
}

function item(marker: string, head: string, entry: ListItem): string {
  const indent = " ".repeat(marker.length);
  const below = entry.children.length === 0 ? "" : `\n\n${blocks(entry.children)}`;
  return prefixed(`${head}${below}`, marker, indent);
}

/** `other` picks the second marker, so two neighbouring lists stay two lists. */
function list(node: Extract<Block, { type: "list" | "tasks" }>, other: boolean): string {
  const bullet = other ? "*" : "-";
  if (node.type === "tasks") {
    if (node.items.length === 0) return "<x-tasks/>";
    return node.items
      .map((task) => {
        const head = `[${task.checked ? "x" : " "}] ${block(task.content) || "<x-p/>"}`;
        return prefixed(head, `${bullet} `, "  ");
      })
      .join("\n");
  }
  if (node.items.length === 0) return `<x-list-${node.style}/>`;
  return node.items
    .map((entry, i) => {
      const marker = node.style === "bullet" ? `${bullet} ` : `${i + 1}${other ? ")" : "."} `;
      return item(marker, block(entry.content) || "<x-p/>", entry);
    })
    .join("\n");
}

function one(node: Block, other: boolean): string {
  switch (node.type) {
    case "heading": {
      const text = block(node.content, false).replace(/(?<!\\)#$/, "\\#");
      const hashes = "#".repeat(node.level);
      return text === "" ? hashes : `${hashes} ${text}`;
    }
    case "paragraph":
      return block(node.content) || "<x-p/>";
    case "list":
    case "tasks":
      return list(node, other);
    case "quote": {
      const cite = node.cite === undefined ? [] : [`<x-cite/>${plain(node.cite)}`];
      const inside = node.children.length === 0 ? [] : [blocks(node.children)];
      return prefixed([...inside, ...cite].join("\n\n"), "> ", "> ");
    }
    case "callout": {
      const head = `[!${node.tone.toUpperCase()}]`;
      const inside = node.children.length === 0 ? [] : [blocks(node.children)];
      return prefixed([head, ...inside].join("\n\n"), "> ", "> ");
    }
    case "code":
      return fenced(node);
    case "image": {
      const flags = `${node.size === "wide" ? "?wide" : ""}${node.caption === "" ? "?caption" : ""}`;
      const title = node.caption ? ` "${quoted(node.caption)}"` : "";
      return `![${plain(node.alt)}](asset:${node.assetId}${flags}${title})`;
    }
    case "table":
      return table(node);
    case "embed":
      return `[${plain(node.title)}](${node.provider}:${node.videoId})`;
    case "divider":
      return "***";
    default:
      return assert.fail(`unknown block type ${(node as { type: string }).type}`);
  }
}

function family(node: Block): string | undefined {
  if (node.type === "tasks") return "bullet";
  return node.type === "list" ? node.style : undefined;
}

function blocks(nodes: readonly Block[]): string {
  let other = false;
  return nodes
    .map((node, i) => {
      const before = nodes[i - 1];
      const clash = before !== undefined && family(before) === family(node);
      other = family(node) !== undefined && clash && !other;
      return one(node, other);
    })
    .join("\n\n");
}

function citedIn(content: readonly Inline[]): string[] {
  return content.flatMap((inline) => {
    if (inline.type === "note") return [inline.noteId.toLowerCase()];
    return inline.type === "link" ? citedIn(inline.content) : [];
  });
}

function definitions(doc: Doc, notes: Notes): string[] {
  const contents = new Map<string, readonly Inline[]>();
  for (const visit of walk(doc.blocks)) {
    if (visit.kind !== "inline") continue;
    for (const id of citedIn(visit.content)) contents.set(id, []);
  }
  for (const [id, content] of notes) {
    contents.set(id.toLowerCase(), content);
    for (const cited of citedIn(content)) {
      if (!contents.has(cited)) contents.set(cited, []);
    }
  }
  return [...contents].map(([id, content]) => {
    const text = block(content, false);
    return text === "" ? `[^${id}]:` : `[^${id}]: ${text}`;
  });
}

/**
 * Readable Markdown that fromMarkdown reads back. Own forms: `> [!NOTE|TIP|WARNING]`, `<x-cite/>`,
 * `[title](youtube:ID)`, `![alt](asset:ID?wide "caption")`, a fence's `caption="..."` (`.` for no
 * language), and the empty tags `<x-br/>`, `<x-sep/>`, `<x-p/>`, `<x-tasks/>`, `<x-list-bullet/>`.
 */
export function toMarkdown(doc: Doc, notes: Notes): string {
  const parts = [blocks(doc.blocks), ...definitions(doc, notes)].filter((part) => part !== "");
  return parts.length === 0 ? "" : `${parts.join("\n\n")}\n`;
}
