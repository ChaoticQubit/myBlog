import assert from "node:assert/strict";
import { Fragment, type ReactNode } from "react";
import { type BlockComponents, DEFAULT_COMPONENTS, type DocImage, each } from "./elements";
import type { Highlights } from "./highlight";
import { type Block, type BlockId, type Doc, type Inline, type Mark, walk } from "./model";
import type { Outline } from "./outline";
import { isSafeHref } from "./parse";

export * from "./elements";
export type { CodeLines, Highlights, Token, TokenKind } from "./highlight";

export type DocImages = Readonly<Record<string, DocImage>>;

export type DocNote = {
  readonly id: string;
  readonly number?: number;
  readonly content?: readonly Inline[];
  readonly label?: string;
  readonly title?: string;
};

export type DocUpdate = {
  readonly anchor: string;
  readonly label: string;
  readonly date: { readonly iso: string };
  readonly passage?: { readonly blockId: string };
};

export type DocViewProps = {
  readonly doc: Doc;
  readonly outline: Outline;
  readonly images?: DocImages;
  readonly notes?: readonly DocNote[];
  readonly updates?: readonly DocUpdate[];
  readonly highlights?: Highlights;
  readonly components?: Partial<BlockComponents>;
  /** Set on the one document whose first image is the first on the page. */
  readonly eagerFirstImage?: boolean;
};

type Citation = { readonly number: number; readonly refs: string[] };

type Citations = {
  readonly byNote: ReadonlyMap<string, Citation>;
  readonly byRef: ReadonlyMap<Inline, { readonly number: number; readonly refId: string }>;
};

const EMBED_SOURCES = {
  youtube: (id: string) => `https://www.youtube-nocookie.com/embed/${id}`,
  vimeo: (id: string) => `https://player.vimeo.com/video/${id}?dnt=1`,
} as const;

const MARK_TAGS = {
  bold: "strong",
  italic: "em",
  strike: "del",
  code: "code",
} as const satisfies Record<Mark, string>;

const MARK_ORDER = Object.keys(MARK_TAGS) as Mark[];
const NOTE_PREFIX = "user-content-fn-";
const REF_PREFIX = "user-content-fnref-";

function noteRefs(content: readonly Inline[]): Extract<Inline, { type: "note" }>[] {
  return content.flatMap((inline) => {
    if (inline.type === "note") return [inline];
    return inline.type === "link" ? noteRefs(inline.content) : [];
  });
}

/**
 * Numbers notes in the order the text first cites them and names every
 * reference. A repeat takes `-2`, or `.2` when `-2` is another note's own id.
 */
function citations(doc: Doc): Citations {
  const found: Extract<Inline, { type: "note" }>[] = [];
  for (const visit of walk(doc.blocks)) {
    if (visit.kind === "inline") found.push(...noteRefs(visit.content));
  }
  const cited = new Set(found.map((ref) => ref.noteId));
  const byNote = new Map<string, Citation>();
  const byRef = new Map<Inline, { number: number; refId: string }>();
  for (const ref of found) {
    const note = byNote.get(ref.noteId) ?? { number: byNote.size + 1, refs: [] };
    byNote.set(ref.noteId, note);
    const nth = note.refs.length + 1;
    const dashed = `${ref.noteId}-${nth}`;
    const suffix = nth === 1 ? ref.noteId : cited.has(dashed) ? `${ref.noteId}.${nth}` : dashed;
    const refId = `${REF_PREFIX}${suffix}`;
    note.refs.push(refId);
    byRef.set(ref, { number: note.number, refId });
  }
  return { byNote, byRef };
}

function marked(text: string, marks: readonly Mark[]): ReactNode {
  return MARK_ORDER.filter((mark) => marks.includes(mark)).reduceRight<ReactNode>((inner, mark) => {
    const Tag = MARK_TAGS[mark];
    return <Tag key={mark}>{inner}</Tag>;
  }, text);
}

function inlines(content: readonly Inline[], cites: Citations): ReactNode[] {
  return each(content, (inline) => oneInline(inline, cites));
}

function oneInline(inline: Inline, cites: Citations): ReactNode {
  switch (inline.type) {
    case "text":
      return marked(inline.text, inline.marks ?? []);
    case "link":
      assert.ok(isSafeHref(inline.href), "a document link must be safe to follow");
      return <a href={inline.href}>{inlines(inline.content, cites)}</a>;
    case "note": {
      const ref = cites.byRef.get(inline);
      if (ref) {
        return (
          <sup>
            <a
              href={`#${NOTE_PREFIX}${inline.noteId}`}
              id={ref.refId}
              data-footnote-ref=""
              aria-describedby="footnote-label"
            >
              {ref.number}
            </a>
          </sup>
        );
      }
      const known = cites.byNote.get(inline.noteId);
      if (!known) return null;
      return (
        <sup>
          <a href={`#${NOTE_PREFIX}${inline.noteId}`}>{known.number}</a>
        </sup>
      );
    }
    case "break":
      return <br />;
    default:
      return assert.fail(`unknown inline type ${(inline satisfies never as Inline).type}`);
  }
}

function footnotes(cites: Citations, notes: readonly DocNote[]): ReactNode {
  if (cites.byNote.size === 0) return null;
  const given = new Map(notes.map((note) => [note.id, note]));
  const items = [...cites.byNote].map(([noteId, { number, refs }]) => {
    const note = given.get(noteId);
    assert.ok(
      note?.number === undefined || note.number === number,
      `note ${noteId} must carry the number the text gives it`,
    );
    const body = note?.content ? inlines(note.content, cites) : (note?.label ?? note?.title);
    let nth = 0;
    const backs = refs.map((refId) => {
      nth += 1;
      return (
        <Fragment key={refId}>
          {nth > 1 || body ? " " : null}
          <a
            href={`#${refId}`}
            data-footnote-backref=""
            aria-label={`Back to reference ${number}${nth > 1 ? `-${nth}` : ""}`}
            className="data-footnote-backref"
          >
            ↩{nth > 1 ? <sup>{nth}</sup> : null}
          </a>
        </Fragment>
      );
    });
    return (
      <li id={`${NOTE_PREFIX}${noteId}`} key={noteId}>
        <p>
          {body}
          {backs}
        </p>
      </li>
    );
  });
  return (
    <section data-footnotes="" className="footnotes">
      <h2 className="sr-only" id="footnote-label">
        Footnotes
      </h2>
      <ol>{items}</ol>
    </section>
  );
}

function updateMarks(updates: readonly DocUpdate[]): ReactNode {
  return updates.map((update) => (
    <p className="update-mark" key={update.anchor}>
      <a href={`#${update.anchor}`}>{`${update.label} on ${update.date.iso}: read what changed`}</a>
    </p>
  ));
}

/**
 * A document as React elements, with the footnote list the margin notes read.
 * `components` replaces the element of any block type. No state and no effects,
 * so it renders on the server.
 */
export function DocView({
  doc,
  outline,
  images = {},
  notes = [],
  updates = [],
  highlights,
  components,
  eagerFirstImage = false,
}: DocViewProps): ReactNode {
  const C: BlockComponents = { ...DEFAULT_COMPONENTS, ...components };
  const cites = citations(doc);
  const blockIds = new Set<string>();
  let firstImage: BlockId | undefined;
  for (const visit of walk(doc.blocks)) {
    if (visit.kind !== "block") continue;
    blockIds.add(visit.block.id);
    if (visit.block.type === "image") firstImage ??= visit.block.id;
  }
  const passages = new Map<string, DocUpdate[]>();
  for (const update of updates) {
    if (!update.passage) continue;
    const { blockId } = update.passage;
    assert.ok(blockIds.has(blockId), `update ${update.anchor} must mark a block of the document`);
    passages.set(blockId, [...(passages.get(blockId) ?? []), update]);
  }

  const run = (content: readonly Inline[]) => inlines(content, cites);
  const blocks = (list: readonly Block[]): ReactNode[] =>
    list.map((block) => {
      const changed = passages.get(block.id);
      return (
        <Fragment key={block.id}>
          {element(block)}
          {changed ? updateMarks(changed) : null}
        </Fragment>
      );
    });

  const element = (block: Block): ReactNode => {
    switch (block.type) {
      case "heading": {
        const anchor = outline.anchors.get(block.id);
        assert.ok(anchor !== undefined, `the outline must hold heading ${block.id}`);
        return (
          <C.heading block={block} anchor={anchor}>
            {run(block.content)}
          </C.heading>
        );
      }
      case "paragraph":
        return <C.paragraph block={block}>{run(block.content)}</C.paragraph>;
      case "list": {
        const items = block.items.map((item) => ({
          content: run(item.content),
          children: blocks(item.children),
        }));
        return <C.list block={block} items={items} />;
      }
      case "tasks": {
        const items = block.items.map((item) => ({
          checked: item.checked,
          content: run(item.content),
        }));
        return <C.tasks block={block} items={items} />;
      }
      case "quote":
        return <C.quote block={block}>{blocks(block.children)}</C.quote>;
      case "callout":
        return <C.callout block={block}>{blocks(block.children)}</C.callout>;
      case "code": {
        const lines = highlights?.get(block.id);
        assert.ok(
          lines === undefined ||
            lines.map((line) => line.map((token) => token.text).join("")).join("\n") ===
              block.code.replaceAll("\r\n", "\n"),
          `the highlighting of ${block.id} must spell its code`,
        );
        return <C.code block={block} lines={lines} />;
      }
      case "image": {
        const image = Object.hasOwn(images, block.assetId) ? images[block.assetId] : undefined;
        const eager = eagerFirstImage && block.id === firstImage;
        return <C.image block={block} image={image} eager={eager} />;
      }
      case "table":
        return (
          <C.table
            block={block}
            header={block.header.map(run)}
            rows={block.rows.map((row) => row.map(run))}
          />
        );
      case "embed": {
        const src = EMBED_SOURCES[block.provider](encodeURIComponent(block.videoId));
        return <C.embed block={block} src={src} />;
      }
      case "divider":
        return <C.divider block={block} />;
      default:
        return block satisfies never;
    }
  };

  return (
    <>
      {blocks(doc.blocks)}
      {footnotes(cites, notes)}
    </>
  );
}
