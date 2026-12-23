import assert from "node:assert/strict";
import { template } from "@myblog/active-template";
import type { PageData, PageName, SiteFrame } from "@myblog/site/pages";
import { metadata } from "@myblog/site/pages/discovery";
import type { SiteIndex } from "@myblog/site/pages/site";
import { frame, type Site } from "@myblog/site/pages/views";
import { DEFAULT_SITE_DESIGN, DEFAULT_SITE_IDENTITY } from "@myblog/site/settings";
import { LateTitle } from "@myblog/ui/LateTitle";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { indexSite, openSite } from "./site-data";

const unreleased = (): SiteFrame => ({
  name: DEFAULT_SITE_IDENTITY.name,
  language: DEFAULT_SITE_IDENTITY.language,
  accent: DEFAULT_SITE_DESIGN.accent,
  colorMode: DEFAULT_SITE_DESIGN.colorMode,
  nav: [],
  widgets: { search: false, newsletter: false, stats: false },
});

export const UNRELEASED_HOME: PageData["home"] = {
  name: DEFAULT_SITE_IDENTITY.name,
  bio: "Nothing has been published here yet.",
  links: {},
  articles: [],
  projects: [],
  now: {},
};

/**
 * One page of the live release in the active template, or a 404 when `build` has nothing.
 * `fallback` is the data shown before the first release. `path` is "" for a page that stands
 * at no address.
 */
export async function show<P extends PageName>(
  name: P,
  path: string,
  build: (site: Site) => PageData[P] | undefined,
  fallback?: PageData[P],
): Promise<ReactNode> {
  const site = await openSite();
  const data = site ? build(site) : fallback;
  if (data === undefined) notFound();
  assert.ok(!site || path === "" || site.index.live.has(path), `${path} is not a live path`);
  const page = template.pages[name] as (data: PageData[P]) => ReactNode;
  return page(data);
}

/**
 * The active template's frame around the page at any address. The root layout calls it, so it
 * stays mounted while a visitor moves between pages, and so does the voice that says a late title.
 */
export async function framed(children: ReactNode): Promise<ReactNode> {
  const site = await openSite();
  const { Frame } = template;
  return (
    <>
      <Frame site={site ? frame(site) : unreleased()}>{children}</Frame>
      <LateTitle />
    </>
  );
}

const settingsOf = () => indexSite()?.settings;

/** What `<html>` says: the released language and the mode a new visitor sees. */
export function documentSettings() {
  const { language } = settingsOf() ?? DEFAULT_SITE_IDENTITY;
  const { colorMode } = settingsOf() ?? DEFAULT_SITE_DESIGN;
  return { language, colorMode };
}

function openGraph(name: string, language: string) {
  const { language: base, region } = new Intl.Locale(language).maximize();
  return { siteName: name, type: "website", locale: region ? `${base}_${region}` : base } as const;
}

/** What every page shares. A page's own title and description replace these. */
export function siteMetadata(): Metadata {
  const index = indexSite();
  const { name, origin, language } = index?.settings ?? DEFAULT_SITE_IDENTITY;
  return {
    metadataBase: new URL(origin),
    title: name,
    alternates: {
      canonical: "./",
      ...(index?.on("rss") ? { types: { "application/rss+xml": `${origin}/feed.xml` } } : {}),
    },
    openGraph: openGraph(name, language),
  };
}

/** The head of the page at `path`; nothing for a path that answers 404. */
export function pageMetadata(path: string): Metadata {
  const index = indexSite();
  const found = index && metadata(index, path);
  if (!index || !found) return {};
  const { title, description, noindex, image } = found;
  const { name, language } = index.settings;
  return {
    title,
    ...(description === undefined ? {} : { description }),
    ...(noindex ? { robots: { index: false, follow: true } } : {}),
    ...(image ? { openGraph: { ...openGraph(name, language), images: [image] } } : {}),
  };
}

/** The addresses of a dynamic page. */
export function staticParams<T>(list: (index: SiteIndex) => T[]): T[] {
  const index = indexSite();
  return index ? list(index) : [];
}
