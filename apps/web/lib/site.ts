import assert from "node:assert/strict";
import { gonePaths, redirects } from "@myblog/site/pages/discovery";
import type { SiteIndex } from "@myblog/site/pages/site";
import { assertCanonical } from "./canonical-path.ts";

export const SITE_ORIGIN = "https://armansinghal.com";
export const SITE_NAME = "armansinghal.com";
export const FEED_DESCRIPTION = "Essays published on armansinghal.com.";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const WRITING_PATH = /^\/writing\/[a-z0-9]+(-[a-z0-9]+)*$/;
const XML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

export type FeedItem = {
  slug: string;
  title: string;
  summary: string;
  date: string;
};

/**
 * Joins a canonical path such as "/writing/a" to the apex origin. Throws on a
 * path that could be read as another host.
 */
export function absoluteUrl(path: string): string {
  assertCanonical(path);
  return `${SITE_ORIGIN}${path}`;
}

/**
 * Escapes text for XML element content and drops the control characters XML
 * 1.0 cannot carry.
 */
export function escapeXml(text: string): string {
  const kept = [...text].filter((char) => isXmlChar(char.codePointAt(0) ?? 0)).join("");
  return kept.replace(/[&<>"']/g, (char) => XML_ESCAPES[char] ?? char);
}

function isXmlChar(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}

function rfc822(day: string): string {
  assert.match(day, DAY, `feed date must be YYYY-MM-DD, got ${day}`);
  const time = Date.parse(`${day}T00:00:00Z`);
  assert.ok(Number.isFinite(time), `feed date is not a real day: ${day}`);
  return new Date(time).toUTCString();
}

/**
 * Renders an RSS 2.0 feed of published essays, newest first. Output depends
 * only on the items, so two builds of the same content are byte-identical.
 */
export function renderFeed(items: readonly FeedItem[]): string {
  const sorted = [...items].sort(
    (a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug),
  );
  const rendered = sorted.map((item) => {
    assert.match(item.slug, SLUG, `feed slug is not canonical: ${item.slug}`);
    const url = escapeXml(absoluteUrl(`/writing/${item.slug}`));
    return [
      "    <item>",
      `      <title>${escapeXml(item.title)}</title>`,
      `      <link>${url}</link>`,
      `      <guid isPermaLink="true">${url}</guid>`,
      `      <description>${escapeXml(item.summary)}</description>`,
      `      <pubDate>${rfc822(item.date)}</pubDate>`,
      "    </item>",
    ].join("\n");
  });
  const newest = sorted[0];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${escapeXml(SITE_NAME)}</title>`,
    `    <link>${escapeXml(absoluteUrl("/"))}</link>`,
    `    <description>${escapeXml(FEED_DESCRIPTION)}</description>`,
    "    <language>en</language>",
    `    <atom:link href="${escapeXml(absoluteUrl("/feed.xml"))}" rel="self" type="application/rss+xml" />`,
    ...(newest ? [`    <lastBuildDate>${rfc822(newest.date)}</lastBuildDate>`] : []),
    ...rendered,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}

/**
 * True when project and shelf data come from the owner's database or from
 * fixtures the caller asked for. False means the local fallback to fixtures,
 * which must never appear in a sitemap.
 */
export function realDataSource(env: Record<string, string | undefined>): boolean {
  return env.MYBLOG_CONTENT === "fixtures" || (env.DATABASE_URL_WEB_READER ?? "") !== "";
}

function writingPath(path: string): string {
  assert.match(path, WRITING_PATH, `${path} is not a writing address`);
  return path;
}

/**
 * What `next.config.ts` takes from the release: the chosen template, the redirects it serves,
 * the addresses that answer 410 and the slugs search may return. All empty before a release.
 */
export function buildValues(index: SiteIndex | undefined) {
  const on = (feature: "writing" | "unfinished") => index?.on(feature) === true;
  return {
    ...(index ? { templateId: index.settings.templateId } : {}),
    redirects: (index ? redirects(index) : []).map(({ from, to }) => ({
      source: writingPath(from),
      destination: writingPath(to),
      permanent: true,
    })),
    withdrawn: (index ? gonePaths(index) : []).map(writingPath),
    searchable: {
      essays: on("writing") ? (index?.articles.map((article) => article.slug) ?? []) : [],
      unfinished: on("unfinished") ? (index?.unfinished.map((entry) => entry.slug) ?? []) : [],
    },
  };
}
