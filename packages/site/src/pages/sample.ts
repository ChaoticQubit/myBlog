import { type DocNote, DocView } from "@myblog/blocks/render";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Live } from "../diff";
import { DEFAULT_FEATURES, type Features } from "../features";
import type { ArticleData, ItemData, ItemKind } from "../kinds";
import type { Body, ResolvedNote, UpdateEntry } from "../pages";
import type { SiteBlob, SiteData } from "../site-data";

export const ORIGIN = "https://example.com";
export const HASH = {
  small: "1".repeat(64),
  large: "2".repeat(64),
  pdf: "3".repeat(64),
} as const;

export const ALL_ON: Features = Object.fromEntries(
  Object.keys(DEFAULT_FEATURES).map((id) => [id, true]),
) as Features;

export function item<K extends ItemKind>(kind: K, id: string, data: ItemData[K]): Live {
  return { kind, id, data, hash: "0".repeat(64) } as Live;
}

export const text = (value: string) => ({ type: "text", text: value }) as const;
export const link = (href: string, label: string) =>
  ({ type: "link", href, content: [text(label)] }) as const;
export const note = (noteId: string) => ({ type: "note", noteId }) as const;

export function doc(...blocks: readonly object[]) {
  return { version: 1, blocks } as unknown as ItemData["page"]["body"];
}
export const para = (id: string, ...content: readonly object[]) => ({
  id,
  type: "paragraph",
  content,
});
export const heading = (id: string, title: string, level = 2) => ({
  id,
  type: "heading",
  level,
  content: [text(title)],
});

export const site = (features: Features = ALL_ON): Live =>
  item("site", "site", {
    name: "Sample Site",
    origin: ORIGIN,
    language: "en",
    features,
    templateId: "margin-notes",
    accent: "#112233",
    colorMode: "dark",
    chatOpener: "Ask me",
  });

export const profile = (data: Partial<ItemData["profile"]> = {}): Live =>
  item("profile", "profile", { name: "Sam Sample", handles: [], body: doc(), ...data });

type Published = Extract<ArticleData, { state: "published" }>;

export function article(slug: string, data: Partial<Published> = {}): Live {
  return item("article", slug, {
    state: "published",
    slug,
    previousSlugs: [],
    title: `Title of ${slug}`,
    summary: `Summary of ${slug}`,
    tags: [],
    publishedOn: "2026-03-01",
    body: doc(),
    notes: [],
    sources: [],
    updates: [],
    session: {},
    share: { noindex: false },
    projects: [],
    ...data,
  });
}

export const withdrawn = (slug: string, previousSlugs: readonly string[] = []): Live =>
  item("article", slug, { state: "withdrawn", slug, previousSlugs });

export const project = (slug: string, data: Partial<ItemData["project"]> = {}): Live =>
  item("project", slug, {
    slug,
    title: `Project ${slug}`,
    status: "active",
    order: 0,
    featured: false,
    topics: [],
    links: [],
    ...data,
  });

export const unfinished = (slug: string, data: Partial<ItemData["unfinished"]> = {}): Live =>
  item("unfinished", slug, {
    slug,
    title: `Unfinished ${slug}`,
    question: "Why?",
    status: "paused",
    lastTouched: "2026-02-10",
    evidence: [],
    body: doc(),
    ...data,
  });

export const image = (id: string): Live =>
  item("asset", id, {
    alt: "A sample",
    caption: "Caption",
    variants: [
      { width: 960, height: 540, blob: HASH.large },
      { width: 480, height: 270, blob: HASH.small },
    ],
  });

export const BLOBS: readonly SiteBlob[] = [
  { hash: HASH.small, mime: "image/webp" },
  { hash: HASH.large, mime: "image/png" },
  { hash: HASH.pdf, mime: "application/pdf" },
];

export const data = (...items: readonly Live[]): SiteData => ({
  release: "release-1",
  items,
  blobs: BLOBS,
});

export function rendered(
  body: Body,
  notes: readonly ResolvedNote[] = [],
  updates: readonly UpdateEntry[] = [],
): string {
  return renderToStaticMarkup(
    createElement(DocView, {
      doc: body.doc,
      outline: body.outline,
      images: body.images,
      ...(body.highlights ? { highlights: body.highlights } : {}),
      notes: notes as readonly DocNote[],
      updates,
    }),
  );
}
