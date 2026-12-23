import assert from "node:assert/strict";
import { FEATURE_IDS } from "@myblog/site/features";
import { type Feed, gonePaths, redirects } from "@myblog/site/pages/discovery";
import type { SiteIndex } from "@myblog/site/pages/site";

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
 * the addresses that answer 410 and the features that are off. All empty before a release.
 */
export function buildValues(index: SiteIndex | undefined) {
  return {
    ...(index ? { templateId: index.settings.templateId } : {}),
    redirects: (index ? redirects(index) : []).map(({ from, to }) => ({
      source: writingPath(from),
      destination: writingPath(to),
      permanent: true,
    })),
    withdrawn: (index ? gonePaths(index) : []).map(writingPath),
    off: index ? FEATURE_IDS.filter((id) => !index.on(id)) : [],
  };
}

/** The line on the home page's share card, which may not promise writing a site does not have. */
export const tagline = (writing: boolean): string =>
  writing ? "Essays and the work behind them" : "A personal site";
