import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { type FeatureId, isOn } from "../features";
import type { ItemData, ItemKind } from "../kinds";
import type { Day } from "../pages";
import type { SiteData } from "../site-data";

export type Published = Extract<ItemData["article"], { state: "published" }>;
export type Entry<K extends ItemKind> = { readonly id: string; readonly data: ItemData[K] };
export type Filter = { readonly topic?: string; readonly year?: string };
export type ArticleFilter = Filter & { readonly segments: readonly string[] };
export type MediaFile = { readonly path: string; readonly hash: string; readonly mime: string };

/** A release sorted for the pages: what is live, in the order each page prints it. */
export type SiteIndex = {
  readonly settings: ItemData["site"];
  readonly on: (feature: FeatureId) => boolean;
  readonly profile?: ItemData["profile"];
  readonly articles: readonly Published[];
  readonly withdrawn: readonly string[];
  readonly moved: ReadonlyMap<string, string>;
  readonly projects: readonly ItemData["project"][];
  readonly unfinished: readonly ItemData["unfinished"][];
  readonly shelf: readonly Entry<"shelf">[];
  readonly resume: readonly Entry<"resume">[];
  readonly resumePdf?: string;
  readonly contacts: readonly Entry<"contact">[];
  readonly pages: ReadonlyMap<string, ItemData["page"]>;
  readonly assets: ReadonlyMap<string, ItemData["asset"]>;
  readonly mimes: ReadonlyMap<string, string>;
  readonly live: ReadonlySet<string>;
};

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  "image/webp": "webp",
  "image/png": "png",
  "image/jpeg": "jpg",
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PLAIN_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const YEAR = /^\d{4}$/;

export const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const FORMATS = {
  short: { year: "numeric", month: "short", day: "numeric" },
  long: { year: "numeric", month: "long", day: "numeric" },
  monthDay: { month: "short", day: "numeric" },
} as const;

/** A calendar day, formatted in UTC so no time zone can move it. */
export function dayOf(iso: string, style: keyof typeof FORMATS | "iso" = "short"): Day {
  const time = new Date(`${iso}T00:00:00Z`);
  assert.ok(
    DAY.test(iso) && !Number.isNaN(time.getTime()) && time.toISOString().startsWith(iso),
    `${iso} is not a calendar day`,
  );
  if (style === "iso") return { iso, label: iso };
  const format = new Intl.DateTimeFormat("en-US", { ...FORMATS[style], timeZone: "UTC" });
  return { iso, label: format.format(time) };
}

/** The one address form of an image's bytes. The media route serves exactly these. */
export function mediaPath(hash: string, width: number, mime: string): string {
  const extension = IMAGE_TYPES[mime];
  assert.ok(extension !== undefined, `${mime} is not an image type`);
  return `/media/${hash}-${width}.${extension}`;
}

export function variantsOf(index: Pick<SiteIndex, "mimes">, asset: ItemData["asset"]) {
  return [...asset.variants]
    .sort((a, b) => a.width - b.width)
    .map(({ width, height, blob }) => {
      const mime = index.mimes.get(blob);
      assert.ok(mime !== undefined, `the release lists no blob ${blob}`);
      return { width, height, hash: blob, mime, src: mediaPath(blob, width, mime) };
    });
}

/** Every image address of the release, with the blob that answers it. */
export function mediaFiles(index: SiteIndex): MediaFile[] {
  const found = new Map<string, MediaFile>();
  for (const asset of index.assets.values()) {
    for (const { src, hash, mime } of variantsOf(index, asset)) {
      found.set(src, { path: src, hash, mime });
    }
  }
  return [...found.values()].sort((a, b) => compare(a.path, b.path));
}

export const resumePdf = (index: SiteIndex): string | undefined =>
  index.on("resume") ? index.resumePdf : undefined;

export const hasContact = (index: SiteIndex): boolean =>
  index.contacts.length > 0 || (index.profile?.handles.length ?? 0) > 0;

export const normalizeTag = (tag: string) => tag.normalize("NFKC").toLowerCase().trim();

/** The address segment of a tag, the same one today's writing index gives it. */
export function topicSlug(tag: string): string {
  const normalized = normalizeTag(tag);
  if (PLAIN_SLUG.test(normalized)) return normalized;
  const clean = normalized.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const hash = createHash("sha256").update(normalized).digest("hex").slice(0, 8);
  return `${clean === "" ? "t" : clean}-${hash}`;
}

export function topicsOf(articles: readonly Published[]): { slug: string; label: string }[] {
  const found = new Map<string, { slug: string; label: string }>();
  for (const tag of articles.flatMap((article) => article.tags)) {
    const slug = topicSlug(tag);
    const known = found.get(slug);
    assert.ok(
      known === undefined || normalizeTag(known.label) === normalizeTag(tag),
      `tags ${known?.label} and ${tag} share one topic address`,
    );
    if (!known) found.set(slug, { slug, label: tag });
  }
  return [...found.values()].sort((a, b) => compare(a.slug, b.slug));
}

export const yearsOf = (articles: readonly Published[]): string[] =>
  [...new Set(articles.map((article) => article.publishedOn.slice(0, 4)))].sort().reverse();

export const filterArticles = (articles: readonly Published[], { topic, year }: Filter) =>
  articles.filter(
    (article) =>
      (year === undefined || article.publishedOn.startsWith(`${year}-`)) &&
      (topic === undefined || article.tags.some((tag) => topicSlug(tag) === topic)),
  );

export const filterSegments = ({ topic, year }: Filter): string[] => [
  ...(topic === undefined ? [] : ["topic", topic]),
  ...(year === undefined ? [] : ["year", year]),
];

export function filterPath(filter: Filter): string {
  const segments = filterSegments(filter);
  return segments.length === 0 ? "/writing" : `/writing/by/${segments.join("/")}`;
}

/** Reads the segments under /writing/by back into a filter, or undefined when they are none. */
export function parseFilter(segments: readonly string[]): Filter | undefined {
  const [first, value, third, last] = segments;
  if (segments.length === 2 && first === "topic" && value) return { topic: value };
  if (segments.length === 2 && first === "year" && YEAR.test(value ?? "")) return { year: value };
  const pair = segments.length === 4 && first === "topic" && third === "year";
  return pair && value && YEAR.test(last ?? "") ? { topic: value, year: last } : undefined;
}

/** Every non-empty filter that has an article: each topic, each year and each pair. */
export function articleFilters(index: Pick<SiteIndex, "on" | "articles">): ArticleFilter[] {
  if (!index.on("writing")) return [];
  const topics = topicsOf(index.articles).map(({ slug }) => slug);
  const years = yearsOf(index.articles);
  const all: Filter[] = [
    ...topics.map((topic) => ({ topic })),
    ...years.map((year) => ({ year })),
    ...topics.flatMap((topic) => years.map((year) => ({ topic, year }))),
  ];
  return all
    .filter((filter) => filterArticles(index.articles, filter).length > 0)
    .map((filter) => ({ ...filter, segments: filterSegments(filter) }));
}

export const articleSlugs = (index: SiteIndex): string[] =>
  index.on("writing") ? index.articles.map((article) => article.slug) : [];

export const projectSlugs = (index: SiteIndex): string[] =>
  index.on("projects") ? index.projects.map((project) => project.slug) : [];

function unique(slugs: readonly string[], kind: string): void {
  const repeated = slugs.find((slug, at) => slugs.indexOf(slug) !== at);
  assert.ok(repeated === undefined, `two live ${kind} claim the slug ${repeated}`);
}

function livePaths(index: Omit<SiteIndex, "live">): Set<string> {
  const paths = ["/", "/privacy", "/sitemap.xml", "/robots.txt"];
  const { on } = index;
  if (index.profile) paths.push("/about");
  if (on("writing")) {
    paths.push("/writing", ...index.articles.map((article) => `/writing/${article.slug}`));
    paths.push(...articleFilters(index).map(filterPath));
  }
  if (on("projects")) {
    paths.push("/projects", ...index.projects.map((project) => `/projects/${project.slug}`));
  }
  if (on("shelf")) paths.push("/shelf");
  if (on("unfinished")) paths.push("/unfinished");
  if (on("resume")) paths.push("/resume", ...(index.resumePdf ? ["/resume.pdf"] : []));
  if (on("contact")) paths.push("/contact");
  if (on("search")) paths.push("/search");
  if (on("rss")) paths.push("/feed.xml");
  for (const asset of index.assets.values()) {
    paths.push(...variantsOf(index, asset).map((variant) => variant.src));
  }
  return new Set(paths);
}

/**
 * Sorts a release for the pages. Undefined before the first release, which
 * holds no site item: the one thing a route checks to show its empty state.
 */
export function indexSite(data: SiteData): SiteIndex | undefined {
  const of = <K extends ItemKind>(kind: K): Entry<K>[] =>
    data.items.flatMap((item) =>
      item.kind === kind ? [{ id: item.id, data: item.data as ItemData[K] }] : [],
    );
  const settings = of("site")[0]?.data;
  if (!settings) return undefined;

  const all = of("article").map((entry) => entry.data);
  const articles = all
    .flatMap((article) => (article.state === "published" ? [article] : []))
    .sort((a, b) => compare(b.publishedOn, a.publishedOn) || compare(a.slug, b.slug));
  unique(
    all.flatMap((article) => [article.slug, ...article.previousSlugs]),
    "articles",
  );
  const projects = of("project")
    .sort((a, b) => a.data.order - b.data.order || compare(a.id, b.id))
    .map((entry) => entry.data);
  unique(
    projects.map((project) => project.slug),
    "projects",
  );
  const unfinished = of("unfinished")
    .map((entry) => entry.data)
    .sort((a, b) => compare(b.lastTouched, a.lastTouched) || compare(a.slug, b.slug));
  unique(
    unfinished.map((entry) => entry.slug),
    "unfinished entries",
  );
  const profile = of("profile")[0]?.data;
  const pdf = of("resume_pdf")[0]?.data.blob;

  const index = {
    settings,
    on: (feature: FeatureId) => isOn(settings.features, feature),
    ...(profile ? { profile } : {}),
    articles,
    withdrawn: all
      .filter((article) => article.state === "withdrawn")
      .flatMap((article) => [article.slug, ...article.previousSlugs])
      .sort(),
    moved: new Map(
      articles.flatMap((article) =>
        article.previousSlugs.map((old): [string, string] => [old, article.slug]),
      ),
    ),
    projects,
    unfinished,
    shelf: of("shelf").sort(
      (a, b) =>
        a.data.order - b.data.order ||
        compare(b.data.startedOn ?? "", a.data.startedOn ?? "") ||
        compare(b.id, a.id),
    ),
    resume: of("resume").sort((a, b) => a.data.order - b.data.order || compare(a.id, b.id)),
    ...(pdf ? { resumePdf: pdf } : {}),
    contacts: of("contact").sort((a, b) => a.data.order - b.data.order || compare(a.id, b.id)),
    pages: new Map(of("page").map((entry) => [entry.data.slug, entry.data])),
    assets: new Map(of("asset").map((entry) => [entry.id, entry.data])),
    mimes: new Map(data.blobs.map((blob) => [blob.hash, blob.mime])),
  };
  return { ...index, live: livePaths(index) };
}

const hostless = (href: string) => href.startsWith("/") && !href.startsWith("//");

/**
 * Where a stored address may point, or undefined when the link must go. A path
 * of this site, written as a path or with its origin, stays only while something
 * answers it, and a renamed article's old address becomes its current one.
 * `http` keeps plain http, which only prose may carry.
 */
export function resolveHref(
  index: SiteIndex,
  href: string,
  { http = false }: { readonly http?: boolean } = {},
): string | undefined {
  if (href.startsWith("#")) return href;
  const { origin } = index.settings;
  const url = URL.parse(href, origin);
  if (!url) return undefined;
  if (!hostless(href) && url.origin !== origin) {
    const allowed = ["https:", "mailto:", ...(http ? ["http:"] : [])];
    return allowed.includes(url.protocol) ? href : undefined;
  }
  if (url.origin !== origin) return undefined;
  const path = url.pathname.replace(/(?<=.)\/+$/, "");
  const old = path.startsWith("/writing/") ? index.moved.get(path.slice("/writing/".length)) : "";
  const current = old ? `/writing/${old}` : path;
  return index.live.has(current) ? `${current}${url.search}${url.hash}` : undefined;
}

/** A stored link as a page prints it, or nothing when its address must go. */
export function viewLinks(
  index: SiteIndex,
  links: readonly { readonly label: string; readonly url: string }[],
): { label: string; href: string }[] {
  return links.flatMap(({ label, url }) => {
    const href = resolveHref(index, url);
    return href === undefined ? [] : [{ label, href }];
  });
}
