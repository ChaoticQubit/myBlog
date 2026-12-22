import assert from "node:assert/strict";
import { type Feed, gonePaths, redirects } from "@myblog/site/pages/discovery";
import type { SiteIndex } from "@myblog/site/pages/site";
import { assertCanonical } from "./canonical-path.ts";

export const SITE_ORIGIN = "https://armansinghal.com";
export const SITE_NAME = "armansinghal.com";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const WRITING_PATH = /^\/writing\/[a-z0-9]+(-[a-z0-9]+)*$/;
const XML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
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
 * Renders the RSS 2.0 channel that the feed builder made, its entries in the order given.
 */
export function renderFeed({ title, description, language, link, self, entries }: Feed): string {
  const rendered = entries.map((entry) => {
    const path = entry.url.slice(link.length - 1);
    assert.ok(
      entry.url.startsWith(link) && WRITING_PATH.test(path),
      `feed address is not a writing page of the site: ${entry.url}`,
    );
    const url = escapeXml(entry.url);
    return [
      "    <item>",
      `      <title>${escapeXml(entry.title)}</title>`,
      `      <link>${url}</link>`,
      `      <guid isPermaLink="true">${url}</guid>`,
      `      <description>${escapeXml(entry.summary)}</description>`,
      `      <pubDate>${rfc822(entry.date)}</pubDate>`,
      "    </item>",
    ].join("\n");
  });
  const newest = entries[0];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${escapeXml(title)}</title>`,
    `    <link>${escapeXml(link)}</link>`,
    `    <description>${escapeXml(description)}</description>`,
    `    <language>${escapeXml(language)}</language>`,
    `    <atom:link href="${escapeXml(self)}" rel="self" type="application/rss+xml" />`,
    ...(newest ? [`    <lastBuildDate>${rfc822(newest.date)}</lastBuildDate>`] : []),
    ...rendered,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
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
