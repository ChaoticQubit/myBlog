import { type Highlights, highlightDoc } from "@myblog/blocks/highlight";
import type { Doc } from "@myblog/blocks/model";
import { navFor } from "../features";
import { RESUME_KINDS, SHELF_KINDS, type ShelfKind, type UnfinishedStatus } from "../kinds";
import type { ArticleSummary, ExternalLink, PageData, ResumeSection, SiteFrame } from "../pages";
import type { SiteData } from "../site-data";
import { bodyOf, notesOf, sessionOf, updatesOf } from "./body";
import { imageOf, shareOf } from "./discovery";
import {
  dayOf,
  type Filter,
  filterArticles,
  filterPath,
  hasContact,
  indexSite,
  type Published,
  resolveHref,
  resumePdf,
  type SiteIndex,
  topicsOf,
  viewLinks,
  yearsOf,
} from "./site";

export type Site = {
  readonly index: SiteIndex;
  readonly highlights: ReadonlyMap<Doc, Highlights>;
};

const HOME_ARTICLES = 4;
const HOME_PROJECTS = 3;
const HISTORY_ID = "changes_of_mind";
const PARAGRAPH_BREAK = /\r?\n\s*\r?\n/;
const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);
const LINKEDIN_HOSTS = new Set(["linkedin.com", "www.linkedin.com"]);
const STATUS_LABELS: Readonly<Record<UnfinishedStatus, string>> = {
  exploring: "Exploring",
  paused: "Paused",
  stopped: "Stopped",
  resumed: "Resumed",
  completed: "Completed",
};
const SHELF_HEADINGS: Readonly<Record<ShelfKind, string>> = {
  book: "Reading",
  film: "Watching",
  game: "Playing",
};
const RESUME_HEADINGS = {
  role: "Roles",
  education: "Education",
  project: "Selected projects",
  skill: "Skills",
} as const;

/**
 * The one asynchronous step: indexes the release and colours the code of every
 * document. Every page builder after it is synchronous. Undefined before the
 * first release.
 */
export async function openSite(data: SiteData): Promise<Site | undefined> {
  const index = indexSite(data);
  if (!index) return undefined;
  const docs = [
    ...index.articles,
    ...index.unfinished,
    ...index.pages.values(),
    ...(index.profile ? [index.profile] : []),
  ].map((item) => item.body);
  const highlights = new Map<Doc, Highlights>();
  for (const doc of docs) highlights.set(doc, await highlightDoc(doc));
  return { index, highlights };
}

const colours = (site: Site, doc: Doc) => {
  const highlights = site.highlights.get(doc);
  return highlights ? { highlights } : {};
};

const paragraphs = (text: string | undefined) =>
  (text ?? "").split(PARAGRAPH_BREAK).filter((paragraph) => paragraph.trim() !== "");

function summaryOf(article: Published, style: "short" | "monthDay" = "short"): ArticleSummary {
  const { slug, title, summary, tags, publishedOn } = article;
  return {
    slug,
    href: `/writing/${slug}`,
    title,
    summary,
    date: dayOf(publishedOn, style),
    tags,
  };
}

function externals(
  index: SiteIndex,
  links: readonly { readonly label: string; readonly url: string }[],
): ExternalLink[] {
  return viewLinks(index, links).map((link) => ({
    ...link,
    external: link.href.startsWith("https://"),
  }));
}

export function home(site: Site): PageData["home"] {
  const { index } = site;
  const { profile, on } = index;
  const handle = (hosts: ReadonlySet<string>) =>
    profile?.handles.find(({ url }) => {
      const parsed = URL.parse(url);
      return parsed?.protocol === "https:" && hosts.has(parsed.hostname);
    })?.url;
  const github = handle(GITHUB_HOSTS);
  const linkedin = handle(LINKEDIN_HOSTS);

  const numbered = (on("projects") ? index.projects : [])
    .toSorted((a, b) => Number(b.featured) - Number(a.featured))
    .slice(0, HOME_PROJECTS)
    .map(({ slug, title, summary }, at) => ({
      slug,
      href: `/projects/${slug}`,
      name: title,
      ...(summary === undefined ? {} : { blurb: summary }),
      number: at + 1,
    }));

  const articles = (on("writing") ? index.articles : []).slice(0, HOME_ARTICLES).map((article) => {
    const found = numbered.find((project) => project.slug === article.projects[0]);
    return {
      ...summaryOf(article),
      ...(found
        ? { reference: { label: found.name, href: `#project-${found.slug}`, number: found.number } }
        : {}),
    };
  });

  const now: { [K in ShelfKind]?: string } = {};
  for (const { data } of on("shelf") ? index.shelf : []) {
    if (data.finishedOn === undefined) now[data.kind] ??= data.title;
  }

  return {
    name: profile?.name ?? index.settings.name,
    ...(profile?.shortBio === undefined ? {} : { bio: profile.shortBio }),
    links: {
      ...(github ? { github } : {}),
      ...(linkedin ? { linkedin } : {}),
      ...(on("contact") && hasContact(index) ? { contact: "/contact" } : {}),
    },
    articles,
    projects: numbered,
    now,
  };
}

export function articles(site: Site, filter: Filter = {}): PageData["articles"] | undefined {
  const { index } = site;
  if (!index.on("writing")) return undefined;
  const shown = filterArticles(index.articles, filter);
  const filtered = filter.topic !== undefined || filter.year !== undefined;
  if (filtered && shown.length === 0) return undefined;

  const topics = topicsOf(index.articles);
  const has = (pair: Filter) => filterArticles(index.articles, pair).length > 0;
  const topicHref = (topic?: string) => {
    const pair = { topic, year: filter.year };
    return filterPath(has(pair) ? pair : { topic });
  };
  const yearHref = (year?: string) => {
    const pair = { topic: filter.topic, year };
    return filterPath(has(pair) ? pair : { year });
  };
  const named = [
    ...(filter.topic
      ? [topics.find((topic) => topic.slug === filter.topic)?.label ?? filter.topic]
      : []),
    ...(filter.year ? [filter.year] : []),
  ];
  return {
    title: filtered ? `Writing: ${named.join(", ")}` : "Writing",
    topics: [
      { label: "All", href: topicHref(), current: filter.topic === undefined },
      ...topics.map(({ slug, label }) => ({
        label,
        href: topicHref(slug),
        current: filter.topic === slug,
      })),
    ],
    years: [
      { label: "All", href: yearHref(), current: filter.year === undefined },
      ...yearsOf(index.articles).map((year) => ({
        label: year,
        href: yearHref(year),
        current: filter.year === year,
      })),
    ],
    groups: yearsOf(shown).map((year) => ({
      label: year,
      articles: filterArticles(shown, { year }).map((article) => summaryOf(article, "monthDay")),
    })),
  };
}

export function article(site: Site, slug: string): PageData["article"] | undefined {
  const { index } = site;
  if (!index.on("writing")) return undefined;
  const found = index.articles.find((candidate) => candidate.slug === slug);
  if (!found) return undefined;
  const notes = notesOf(index, found);
  const body = bodyOf(index, found.body, {
    ...colours(site, found.body),
    notes: new Set(notes.map((note) => note.id)),
  });
  const entries = updatesOf(index, found, body);
  const latest = entries.at(-1);
  const session = sessionOf(index, found);
  const image = imageOf(index, found.share.imageId);
  return {
    ...summaryOf(found),
    ...(found.updatedOn === undefined ? {} : { updated: dayOf(found.updatedOn) }),
    body,
    notes,
    ...(session ? { session } : {}),
    ...(latest ? { history: { id: HISTORY_ID, latest: latest.date, entries } } : {}),
    share: { ...shareOf(found), ...(image ? { image } : {}), noindex: found.share.noindex },
    comments: index.on("comments"),
  };
}

export function projects(site: Site): PageData["projects"] | undefined {
  if (!site.index.on("projects")) return undefined;
  return {
    projects: site.index.projects.map(({ slug, title, summary }) => ({
      slug,
      href: `/projects/${slug}`,
      title,
      ...(summary === undefined ? {} : { summary }),
    })),
  };
}

export function project(site: Site, slug: string): PageData["project"] | undefined {
  const { index } = site;
  if (!index.on("projects")) return undefined;
  const found = index.projects.find((candidate) => candidate.slug === slug);
  if (!found) return undefined;
  const { title, summary, description, status, language, topics } = found;
  const { repositoryUrl, demoUrl, links } = found;
  return {
    slug,
    title,
    ...(summary === undefined ? {} : { summary }),
    facts: [status, language ?? "", ...topics].filter((fact) => fact !== ""),
    paragraphs: paragraphs(description),
    links: viewLinks(index, [
      ...(repositoryUrl ? [{ label: "Repository", url: repositoryUrl }] : []),
      ...(demoUrl ? [{ label: "Demo", url: demoUrl }] : []),
      ...links,
    ]),
    comments: index.on("comments"),
  };
}

export function shelf(site: Site): PageData["shelf"] | undefined {
  const { index } = site;
  if (!index.on("shelf")) return undefined;
  const span = (startedOn: string | undefined, finishedOn: string | undefined) => {
    if (finishedOn === undefined) return startedOn ? `Since ${startedOn}` : "Now";
    return startedOn ? `${startedOn} to ${finishedOn}` : `Finished ${finishedOn}`;
  };
  return {
    groups: SHELF_KINDS.flatMap((kind) => {
      const entries = index.shelf
        .filter((entry) => entry.data.kind === kind)
        .map(({ data: { title, creator, url, note, startedOn, finishedOn } }) => {
          const href = url === undefined ? undefined : resolveHref(index, url);
          return {
            title,
            ...(creator === undefined ? {} : { creator }),
            ...(href === undefined ? {} : { href }),
            ...(note === undefined ? {} : { note }),
            span: span(startedOn, finishedOn),
          };
        });
      return entries.length > 0 ? [{ kind, heading: SHELF_HEADINGS[kind], entries }] : [];
    }),
  };
}

export function unfinished(site: Site): PageData["unfinished"] | undefined {
  const { index } = site;
  if (!index.on("unfinished")) return undefined;
  return {
    entries: index.unfinished.map((entry) => {
      const { slug, title, question, status, lastTouched, nextExperiment } = entry;
      const shown = index.on("projects")
        ? index.projects.find((candidate) => candidate.slug === entry.project)
        : undefined;
      return {
        slug,
        title,
        question,
        status,
        statusLabel: STATUS_LABELS[status],
        lastTouched: dayOf(lastTouched),
        body: bodyOf(index, entry.body, { ...colours(site, entry.body), prefix: slug }),
        ...(nextExperiment === undefined ? {} : { nextExperiment }),
        evidence: entry.evidence.flatMap((stored) => {
          const href = resolveHref(index, stored);
          if (href === undefined) return [];
          const label = href.startsWith("/") ? href : new URL(href).host || href;
          return [{ label, href }];
        }),
        ...(shown ? { projectHref: `/projects/${shown.slug}` } : {}),
      };
    }),
  };
}

export function about(site: Site): PageData["about"] | undefined {
  const { index } = site;
  const { profile } = index;
  if (!profile) return undefined;
  return {
    name: profile.name,
    ...(profile.shortBio === undefined ? {} : { shortBio: profile.shortBio }),
    paragraphs: paragraphs(profile.longBio),
    body: bodyOf(index, profile.body, colours(site, profile.body)),
    handles: externals(index, profile.handles),
  };
}

export function resume(site: Site): PageData["resume"] | undefined {
  const { index } = site;
  if (!index.on("resume")) return undefined;
  const updated = index.resume.map((entry) => entry.data.updatedOn).toSorted();
  const newest = updated.at(-1);
  const sections = RESUME_KINDS.flatMap((kind): ResumeSection[] => {
    const entries = index.resume
      .filter((entry) => entry.data.kind === kind)
      .map(({ data: { title, organization, start, end, description, evidence } }) => ({
        title,
        ...(organization === undefined ? {} : { organization }),
        ...(start === undefined && end === undefined
          ? {}
          : { span: `${start ?? ""} to ${end ?? ""}`.trim() }),
        ...(description === undefined ? {} : { description }),
        evidence: viewLinks(
          index,
          evidence.map(({ label, href }) => ({ label, url: href })),
        ),
      }));
    return entries.length > 0 ? [{ kind, heading: RESUME_HEADINGS[kind], entries }] : [];
  });
  return {
    name: index.profile?.name ?? index.settings.name,
    ...(newest === undefined ? {} : { updated: dayOf(newest, "iso") }),
    sections,
    ...(resumePdf(index) ? { pdfHref: "/resume.pdf" } : {}),
  };
}

export function contact(site: Site): PageData["contact"] | undefined {
  const { index } = site;
  if (!index.on("contact")) return undefined;
  return {
    links: index.contacts.flatMap(({ data }) =>
      externals(index, [data]).map((link) => ({ ...link, kind: data.kind })),
    ),
    handles: externals(index, index.profile?.handles ?? []),
    form: index.on("contact_form"),
  };
}

export function search(site: Site): PageData["search"] | undefined {
  const { on } = site.index;
  if (!on("search")) return undefined;
  return {
    browse: navFor(site.index.settings.features).filter(
      ({ href }) => href === "/writing" || href === "/projects",
    ),
  };
}

export function privacy(site: Site): PageData["privacy"] {
  const { index } = site;
  const page = index.pages.get("privacy");
  if (!page) return { title: "Privacy" };
  return { title: page.title, body: bodyOf(index, page.body, colours(site, page.body)) };
}

export function notFound(site: Site): PageData["notFound"] {
  const { on } = site.index;
  return {
    ...(on("writing") ? { writingHref: "/writing" } : {}),
    ...(on("search") ? { searchHref: "/search" } : {}),
  };
}

export function frame(site: Site): SiteFrame {
  const { settings, on } = site.index;
  return {
    name: settings.name,
    language: settings.language,
    accent: settings.accent,
    colorMode: settings.colorMode,
    nav: navFor(settings.features).filter(({ href }) => site.index.live.has(href)),
    ...(on("rss") ? { feedHref: "/feed.xml" } : {}),
    widgets: {
      search: on("search"),
      ...(on("chat")
        ? {
            chat: {
              opener: settings.chatOpener,
              contact: on("contact"),
              search: on("search"),
              writing: on("writing"),
            },
          }
        : {}),
      newsletter: on("newsletter"),
      stats: on("stats"),
    },
  };
}
