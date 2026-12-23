import assert from "node:assert/strict";
import type { Highlights } from "@myblog/blocks/highlight";
import {
  type Block,
  type BlockId,
  type Doc,
  type Inline,
  inlineText,
  walk,
} from "@myblog/blocks/model";
import { type OutlineNode, outline } from "@myblog/blocks/outline";
import { isSafeHref } from "@myblog/blocks/parse";
import type { ArticleSource, CompareOutput } from "../kinds";
import type { Body, Images, ResolvedNote, Session, SessionSource, UpdateEntry } from "../pages";
import { compare, dayOf, type Published, resolveHref, type SiteIndex, variantsOf } from "./site";

const UPDATE_LABELS = { correction: "Correction", judgement: "Judgement" } as const;
const MARKDOWN = /\.(?:md|markdown|mdown|mkdn)$/i;
const SHORT_SHA = 7;

type Run = (content: readonly Inline[]) => Inline[];

/** An inline run with dead links unwrapped to their text and unknown notes dropped. */
function inlineRewriter(
  index: SiteIndex,
  notes: ReadonlySet<string>,
  anchors: ReadonlyMap<string, string>,
): Run {
  const run: Run = (content) =>
    content.flatMap((inline): Inline[] => {
      if (inline.type === "note") return notes.has(inline.noteId) ? [inline] : [];
      if (inline.type !== "link") return [inline];
      const inner = run(inline.content);
      const own = inline.href.startsWith("#") ? anchors.get(inline.href.slice(1)) : undefined;
      const href = own ? `#${own}` : resolveHref(index, inline.href, { http: true });
      return href !== undefined && isSafeHref(href)
        ? [{ type: "link", href, content: inner }]
        : inner;
    });
  return run;
}

function rewrite(blocks: readonly Block[], run: Run): Block[] {
  return blocks.map((block): Block => {
    switch (block.type) {
      case "heading":
      case "paragraph":
        return { ...block, content: run(block.content) };
      case "list":
        return {
          ...block,
          items: block.items.map((item) => ({
            content: run(item.content),
            children: rewrite(item.children, run),
          })),
        };
      case "tasks":
        return {
          ...block,
          items: block.items.map((item) => ({ ...item, content: run(item.content) })),
        };
      case "quote":
      case "callout":
        return { ...block, children: rewrite(block.children, run) };
      case "table":
        return {
          ...block,
          header: block.header.map(run),
          rows: block.rows.map((row) => row.map(run)),
        };
      default:
        return block;
    }
  });
}

function imagesOf(index: SiteIndex, doc: Doc): Images {
  const images: [string, Images[string]][] = [];
  for (const visit of walk(doc.blocks)) {
    if (visit.kind !== "block" || visit.block.type !== "image") continue;
    const { assetId } = visit.block;
    const asset = index.assets.get(assetId);
    assert.ok(asset, `the release holds no image ${assetId}`);
    const variants = variantsOf(index, asset).map(({ width, height, src }) => ({
      width,
      height,
      src,
    }));
    const { alt, caption } = asset;
    images.push([assetId, { alt, ...(caption === undefined ? {} : { caption }), variants }]);
  }
  return Object.fromEntries(images);
}

export type BodyOptions = {
  readonly highlights?: Highlights;
  /** Note keys the page can footnote. A reference to any other is dropped. */
  readonly notes?: ReadonlySet<string>;
  /** Set where several documents share a page, to keep their heading ids apart. */
  readonly prefix?: string;
};

export function bodyOf(
  index: SiteIndex,
  doc: Doc,
  { highlights, notes = new Set(), prefix }: BodyOptions = {},
): Body {
  const name = (anchor: string) => (prefix === undefined ? anchor : `${prefix}--${anchor}`);
  const own = prefix === undefined ? [] : [...outline(doc).anchors.values()];
  const renamed = new Map(own.map((anchor) => [anchor, name(anchor)]));
  const shown: Doc = {
    version: 1,
    blocks: rewrite(doc.blocks, inlineRewriter(index, notes, renamed)),
  };
  const { tree, anchors } = outline(shown);
  const named = (nodes: readonly OutlineNode[]): OutlineNode[] =>
    nodes.map((node) => ({ ...node, anchor: name(node.anchor), children: named(node.children) }));
  return {
    doc: shown,
    outline: {
      tree: named(tree),
      anchors: new Map([...anchors].map(([id, anchor]) => [id, name(anchor)])),
    },
    images: imagesOf(index, shown),
    ...(highlights ? { highlights } : {}),
  };
}

/** Note keys in the order the text first cites them, which is the order of their numbers. */
function cited(doc: Doc): string[] {
  const found = new Set<string>();
  const visit = (content: readonly Inline[]) => {
    for (const inline of content) {
      if (inline.type === "note") found.add(inline.noteId);
      if (inline.type === "link") visit(inline.content);
    }
  };
  for (const step of walk(doc.blocks)) if (step.kind === "inline") visit(step.content);
  return [...found];
}

function pinOf(source: ArticleSource): SessionSource {
  const { owner, repo, commit, path, lines, label, primary } = source;
  const base = `https://github.com/${owner}/${repo}`;
  const file = `${base}/blob/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`;
  let pinHref = file;
  if (lines) {
    const end = lines.start === lines.end ? "" : `-L${lines.end}`;
    pinHref = `${file}${MARKDOWN.test(path) ? "?plain=1" : ""}#L${lines.start}${end}`;
  }
  return {
    label,
    path,
    ...(lines ? { lines } : {}),
    shortSha: commit.slice(0, SHORT_SHA),
    fullSha: commit,
    pinHref,
    commitHref: `${base}/commit/${commit}`,
    primary,
  };
}

export function notesOf(index: SiteIndex, article: Published): ResolvedNote[] {
  const run = inlineRewriter(index, new Set(), new Map());
  return cited(article.body).map((id, at): ResolvedNote => {
    const note = article.notes.find((candidate) => candidate.key === id);
    assert.ok(note, `article ${article.slug} cites note ${id}, which it does not have`);
    const number = at + 1;
    const content = note.content === undefined ? {} : { content: run(note.content) };
    if (note.kind === "text") return { id, number, kind: "text", content: run(note.content) };
    if (note.kind === "compare") {
      const { title, explanation } = note;
      const outputs: readonly [CompareOutput, CompareOutput] = note.outputs;
      return { id, number, kind: "compare", title, explanation, outputs, ...content };
    }
    const source = article.sources.find((candidate) => candidate.key === note.sourceKey);
    assert.ok(source, `note ${id} names source ${note.sourceKey}, which the article does not have`);
    const { label, path, shortSha, pinHref, commitHref } = pinOf(source);
    return {
      id,
      number,
      kind: "source",
      label,
      path,
      ...(source.lines ? { lines: `${source.lines.start}-${source.lines.end}` } : {}),
      shortSha,
      pinHref,
      commitHref,
      ...(note.excerpt === undefined ? {} : { excerpt: note.excerpt }),
      ...content,
    };
  });
}

/** For each block, the heading it is or sits under, where a link to it can land. */
function headingsAbove(body: Body): Map<string, { href: string; title: string }> {
  const found = new Map<string, { href: string; title: string }>();
  let current: { href: string; title: string } | undefined;
  for (const visit of walk(body.doc.blocks)) {
    if (visit.kind !== "block") continue;
    const { block } = visit;
    const anchor = body.outline.anchors.get(block.id);
    if (block.type === "heading" && anchor !== undefined) {
      current = { href: `#${anchor}`, title: inlineText(block.content) };
    }
    if (current) found.set(block.id, current);
  }
  return found;
}

/**
 * Updates oldest first. One is marked on its block when the block is still in
 * the body and a heading at or above it gives the link somewhere to land.
 */
export function updatesOf(index: SiteIndex, article: Published, body: Body): UpdateEntry[] {
  const places = headingsAbove(body);
  return [...article.updates]
    .sort((a, b) => compare(a.date, b.date))
    .map((update) => {
      const { key, kind, previous, current, reason, blockId } = update;
      const place = blockId === undefined ? undefined : places.get(blockId as BlockId);
      return {
        id: key,
        anchor: `update_${key}`,
        kind,
        label: UPDATE_LABELS[kind],
        date: dayOf(update.date),
        previous,
        current,
        reason,
        links: update.links.flatMap((link) => resolveHref(index, link) ?? []),
        ...(place && blockId !== undefined ? { passage: { blockId, ...place } } : {}),
      };
    });
}

export function sessionOf(index: SiteIndex, article: Published): Session | undefined {
  const sources = article.sources.map(pinOf).sort((a, b) => Number(b.primary) - Number(a.primary));
  const project = index.on("projects")
    ? article.projects
        .map((slug) => index.projects.find((candidate) => candidate.slug === slug))
        .find((found) => found !== undefined)
    : undefined;
  const { note, ...saved } = article.session;
  const { book, film, game } = index.on("shelf") ? saved : {};
  if (sources.length === 0 && !project && !book && !film && !game && !note) return undefined;
  return {
    date: dayOf(article.publishedOn, "long"),
    ...(project ? { project: { label: project.slug, href: `/projects/${project.slug}` } } : {}),
    sources,
    ...(book ? { book } : {}),
    ...(film ? { film } : {}),
    ...(game ? { game } : {}),
    ...(note ? { note } : {}),
  };
}
