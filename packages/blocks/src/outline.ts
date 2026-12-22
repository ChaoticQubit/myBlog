import assert from "node:assert/strict";
import { type BlockId, type Doc, type HeadingLevel, type Inline, inlineText, walk } from "./model";

export type OutlineNode = {
  readonly id: BlockId;
  readonly level: HeadingLevel;
  readonly text: string;
  readonly anchor: string;
  readonly children: readonly OutlineNode[];
};

export type Outline = {
  readonly tree: readonly OutlineNode[];
  readonly anchors: ReadonlyMap<BlockId, string>;
};

/** Ids the pages own, so a heading can never take one. */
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

/** Lowercase letters and digits of any script, joined by single hyphens. */
export function slugify(text: string): string {
  const slug = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "section" : slug;
}

function noteRefs(content: readonly Inline[]): string[] {
  return content.flatMap((inline) => {
    if (inline.type === "note") return [inline.noteId];
    return inline.type === "link" ? noteRefs(inline.content) : [];
  });
}

/** How often each note is cited, keyed in the order the document first cites it. */
function citations(doc: Doc): Map<string, number> {
  const counts = new Map<string, number>();
  for (const visit of walk(doc.blocks)) {
    if (visit.kind !== "inline") continue;
    for (const id of noteRefs(visit.content)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

function footnoteIds(counts: ReadonlyMap<string, number>): string[] {
  if (counts.size === 0) return [];
  const ids = ["footnote-label"];
  for (const [noteId, count] of counts) {
    const id = noteId.toLowerCase();
    ids.push(`user-content-fn-${id}`, `user-content-fnref-${id}`);
    for (let n = 2; n <= count; n += 1) ids.push(`user-content-fnref-${id}-${n}`);
  }
  return ids;
}

function claimer(taken: readonly string[]): (base: string) => string {
  const used = new Set<string>([...RESERVED_IDS, ...taken]);
  const nextSuffix = new Map<string, number>();
  return (base) => {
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
}

/**
 * The heading tree and each heading's anchor. Anchors equal the ones the
 * Markdown renderer gave the same headings, so published links keep working.
 */
export function outline(doc: Doc): Outline {
  const counts = citations(doc);
  const numbers = new Map([...counts.keys()].map((id, index) => [id, String(index + 1)]));
  const claim = claimer(footnoteIds(counts));
  const anchors = new Map<BlockId, string>();
  const tree: OutlineNode[] = [];
  const open: { level: HeadingLevel; children: OutlineNode[] }[] = [];
  for (const visit of walk(doc.blocks)) {
    if (visit.kind !== "block" || visit.block.type !== "heading") continue;
    const { id, level, content } = visit.block;
    assert.ok(!anchors.has(id), `heading block id ${id} must be unique`);
    const anchor = claim(slugify(inlineText(content, (noteId) => numbers.get(noteId) ?? "")));
    anchors.set(id, anchor);
    const children: OutlineNode[] = [];
    while ((open.at(-1)?.level ?? 0) >= level) open.pop();
    (open.at(-1)?.children ?? tree).push({
      id,
      level,
      text: inlineText(content),
      anchor,
      children,
    });
    open.push({ level, children });
  }
  return { tree, anchors };
}
