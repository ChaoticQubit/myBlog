import type { ResolvedImage } from "../pages";
import {
  filterArticles,
  filterSegments,
  hasContact,
  type Published,
  parseFilter,
  type SiteIndex,
  topicsOf,
  variantsOf,
} from "./site";

export type FeedEntry = {
  readonly url: string;
  readonly title: string;
  readonly summary: string;
  readonly date: string;
};
export type Feed = {
  readonly title: string;
  readonly description: string;
  readonly language: string;
  readonly link: string;
  readonly self: string;
  readonly entries: readonly FeedEntry[];
};
export type SitemapEntry = { readonly url: string; readonly lastModified?: string };
export type Redirect = { readonly from: string; readonly to: string };
export type PageMeta = {
  readonly title: string;
  readonly description?: string;
  readonly canonical: string;
  readonly image?: {
    readonly url: string;
    readonly width: number;
    readonly height: number;
    readonly alt: string;
  };
  readonly noindex: boolean;
};

const DESCRIPTIONS = {
  unfinished: "Experiments and paused work, with the question each one asked.",
  resume: "Roles, education, projects and skills.",
} as const;

export const shareOf = (article: Published) => ({
  title: article.share.title ?? article.title,
  description: article.share.description ?? article.summary,
});

export function imageOf(index: SiteIndex, assetId: string | undefined): ResolvedImage | undefined {
  const asset = assetId === undefined ? undefined : index.assets.get(assetId);
  if (!asset) return undefined;
  const variants = variantsOf(index, asset).map(({ width, height, src }) => ({
    width,
    height,
    src,
  }));
  const { alt, caption } = asset;
  return { alt, ...(caption === undefined ? {} : { caption }), variants };
}

/**
 * The feed's channel and articles, newest first. A noindex article stays: the
 * flag asks search engines to skip a page that readers are still offered on the
 * home page and the writing index.
 */
export function feed(index: SiteIndex): Feed | undefined {
  if (!index.on("rss")) return undefined;
  const { name, origin, language } = index.settings;
  return {
    title: name,
    description: `Essays published on ${name}.`,
    language,
    link: `${origin}/`,
    self: `${origin}/feed.xml`,
    entries: index.articles.map(({ slug, title, summary, publishedOn }) => ({
      url: `${origin}/writing/${slug}`,
      title,
      summary,
      date: publishedOn,
    })),
  };
}

/** The pages with something to show that search engines may index. */
export function sitemap(index: SiteIndex): SitemapEntry[] {
  const { on, settings } = index;
  const paths = ["/"];
  if (on("writing")) paths.push("/writing");
  paths.push("/privacy");
  if (index.profile) paths.push("/about");
  if (on("contact") && hasContact(index)) paths.push("/contact");
  if (on("resume") && index.resume.length > 0) paths.push("/resume");
  if (on("unfinished") && index.unfinished.length > 0) paths.push("/unfinished");
  if (on("projects")) {
    paths.push("/projects", ...index.projects.map((project) => `/projects/${project.slug}`));
  }
  if (on("shelf")) paths.push("/shelf");
  const written = (on("writing") ? index.articles : [])
    .filter((article) => !article.share.noindex)
    .map((article) => ({
      url: `${settings.origin}/writing/${article.slug}`,
      lastModified: article.updatedOn ?? article.publishedOn,
    }));
  return [...paths.map((path) => ({ url: `${settings.origin}${path}` })), ...written];
}

export const robots = ({ settings }: SiteIndex) => ({
  sitemap: `${settings.origin}/sitemap.xml`,
  host: settings.origin,
});

export function redirects(index: SiteIndex): Redirect[] {
  if (!index.on("writing")) return [];
  return [...index.moved].map(([old, current]) => ({
    from: `/writing/${old}`,
    to: `/writing/${current}`,
  }));
}

/** The addresses that answer 410: every address a withdrawn article has had. */
export function gonePaths(index: SiteIndex): string[] {
  return index.on("writing") ? index.withdrawn.map((slug) => `/writing/${slug}`) : [];
}

const PAGE_TITLES: Readonly<Record<string, string>> = {
  "/writing": "Writing",
  "/projects": "Projects",
  "/shelf": "Shelf",
  "/unfinished": "Unfinished",
  "/about": "About",
  "/resume": "Résumé",
  "/contact": "Contact",
  "/search": "Search",
};

type Described = Omit<PageMeta, "canonical" | "noindex"> & { readonly noindex?: boolean };

function describePage(index: SiteIndex, path: string): Described | undefined {
  const { name } = index.settings;
  const titled = (title: string) => `${title} | ${name}`;
  if (path === "/") return { title: name };
  if (path === "/privacy") return { title: titled(index.pages.get("privacy")?.title ?? "Privacy") };
  const [, section, slug] = path.split("/");
  if (path.startsWith("/writing/by/")) {
    const filter = parseFilter(path.split("/").slice(3));
    if (!filter || filterArticles(index.articles, filter).length === 0) return undefined;
    const labels = filterSegments(filter).filter((_, at) => at % 2 === 1);
    const topic = topicsOf(index.articles).find((found) => found.slug === filter.topic);
    if (topic) labels[0] = topic.label;
    return { title: titled(`Writing: ${labels.join(", ")}`) };
  }
  if (section === "writing" && slug) {
    const article = index.articles.find((candidate) => candidate.slug === slug);
    if (!article) return undefined;
    const { title, description } = shareOf(article);
    const image = imageOf(index, article.share.imageId);
    const widest = image?.variants.at(-1);
    return {
      title: titled(title),
      description,
      ...(image && widest
        ? {
            image: {
              url: `${index.settings.origin}${widest.src}`,
              width: widest.width,
              height: widest.height,
              alt: image.alt,
            },
          }
        : {}),
      noindex: article.share.noindex,
    };
  }
  if (section === "projects" && slug) {
    const project = index.projects.find((candidate) => candidate.slug === slug);
    if (!project) return undefined;
    const { title, summary } = project;
    return { title: titled(title), ...(summary === undefined ? {} : { description: summary }) };
  }
  const title = PAGE_TITLES[path];
  if (title === undefined) return undefined;
  const description =
    path === "/about"
      ? index.profile?.shortBio
      : DESCRIPTIONS[section as keyof typeof DESCRIPTIONS];
  return {
    title: titled(title),
    ...(description === undefined ? {} : { description }),
    noindex: path === "/search",
  };
}

/** The head of a page, or undefined for a path no page answers. */
export function metadata(index: SiteIndex, path: string): PageMeta | undefined {
  if (!index.live.has(path)) return undefined;
  const found = describePage(index, path);
  if (!found) return undefined;
  const { noindex = false, ...rest } = found;
  return { ...rest, canonical: `${index.settings.origin}${path}`, noindex };
}
