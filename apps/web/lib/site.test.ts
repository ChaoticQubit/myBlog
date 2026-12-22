import { describe, expect, test } from "bun:test";
import { DEFAULT_FEATURES } from "../../../packages/site/src/features";
import {
  article,
  data,
  site,
  unfinished,
  withdrawn,
} from "../../../packages/site/src/pages/sample";
import { indexSite } from "../../../packages/site/src/pages/site";
import { absoluteUrl, buildValues, escapeXml, renderFeed, SITE_ORIGIN } from "./site.ts";

describe("absoluteUrl", () => {
  test("joins a canonical path to the apex origin", () => {
    expect(SITE_ORIGIN).toBe("https://armansinghal.com");
    expect(absoluteUrl("/")).toBe("https://armansinghal.com/");
    expect(absoluteUrl("/writing/a")).toBe("https://armansinghal.com/writing/a");
  });

  test("rejects a path that is not canonical", () => {
    expect(() => absoluteUrl("writing")).toThrow();
    expect(() => absoluteUrl("//evil.example")).toThrow();
    expect(() => absoluteUrl("/\\evil.example")).toThrow();
  });
});

describe("escapeXml", () => {
  test("escapes the five XML characters", () => {
    expect(escapeXml(`<a href="x">Tom & 'Jerry'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;Tom &amp; &apos;Jerry&apos;&lt;/a&gt;",
    );
  });

  test("drops characters XML 1.0 forbids", () => {
    expect(escapeXml("a\u0000b\u0008c\u000bd")).toBe("abcd");
  });
});

describe("renderFeed", () => {
  const origin = "https://example.com";
  const entry = (slug: string, date: string, title = "Title") => ({
    url: `${origin}/writing/${slug}`,
    title,
    summary: "A summary.",
    date,
  });
  const channel = {
    title: "Sample & Site",
    description: "Essays published on <Sample>.",
    language: "en",
    link: `${origin}/`,
    self: `${origin}/feed.xml`,
    entries: [entry("new", "2026-03-04", "New & <bold>"), entry("old", "2025-01-02")],
  };

  test("renders the channel and its entries in the order given, all escaped", () => {
    const xml = renderFeed(channel);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain("<title>Sample &amp; Site</title>");
    expect(xml).toContain("<description>Essays published on &lt;Sample&gt;.</description>");
    expect(xml.indexOf("/writing/new")).toBeLessThan(xml.indexOf("/writing/old"));
    expect(xml).toContain("<link>https://example.com/writing/new</link>");
    expect(xml).toContain('<guid isPermaLink="true">https://example.com/writing/new</guid>');
    expect(xml).toContain("<title>New &amp; &lt;bold&gt;</title>");
    expect(xml).toContain("<pubDate>Wed, 04 Mar 2026 00:00:00 GMT</pubDate>");
    expect(xml).toContain("<lastBuildDate>Wed, 04 Mar 2026 00:00:00 GMT</lastBuildDate>");
  });

  test("escapes the language and an address that carries markup characters", () => {
    const hostile = "https://a&'b.example";
    const xml = renderFeed({
      ...channel,
      language: 'en"<x>',
      link: `${hostile}/`,
      self: `${hostile}/feed.xml`,
      entries: [],
    });
    expect(xml).toContain("<language>en&quot;&lt;x&gt;</language>");
    expect(xml).toContain("<link>https://a&amp;&apos;b.example/</link>");
    expect(xml).toContain('href="https://a&amp;&apos;b.example/feed.xml"');
    expect(xml).not.toContain("a&'b");
  });

  test("renders a valid empty channel", () => {
    const xml = renderFeed({ ...channel, entries: [] });
    expect(xml).toContain("<channel>");
    expect(xml).not.toContain("<item>");
    expect(xml).not.toContain("lastBuildDate");
  });

  test("rejects an entry whose date is not a calendar day", () => {
    expect(() => renderFeed({ ...channel, entries: [entry("x", "yesterday")] })).toThrow(
      "feed date",
    );
  });

  test("rejects an entry outside the site's writing", () => {
    for (const url of [`${origin}/writing/../x`, "https://evil.example/writing/x"]) {
      expect(() =>
        renderFeed({ ...channel, entries: [{ ...entry("x", "2026-01-01"), url }] }),
      ).toThrow("feed address");
    }
  });
});

describe("buildValues", () => {
  const release = data(
    site(),
    article("kept", { previousSlugs: ["kept-before"] }),
    withdrawn("gone", ["gone-before"]),
    unfinished("paused"),
  );

  test("maps the release to what the config needs", () => {
    expect(buildValues(indexSite(release))).toEqual({
      templateId: "margin-notes",
      redirects: [
        { source: "/writing/kept-before", destination: "/writing/kept", permanent: true },
      ],
      withdrawn: ["/writing/gone", "/writing/gone-before"],
      searchable: { essays: ["kept"], unfinished: ["paused"] },
    });
  });

  test("is empty before the first release", () => {
    expect(buildValues(undefined)).toEqual({
      redirects: [],
      withdrawn: [],
      searchable: { essays: [], unfinished: [] },
    });
  });

  test("offers nothing of a feature that is off", () => {
    const off = { ...release, items: release.items.slice(1) };
    const index = indexSite({
      ...off,
      items: [site({ ...DEFAULT_FEATURES, writing: false, unfinished: false }), ...off.items],
    });
    expect(buildValues(index)).toMatchObject({
      redirects: [],
      withdrawn: [],
      searchable: { essays: [], unfinished: [] },
    });
  });

  test("refuses a path that is not a plain writing address", () => {
    const hostile = [
      data(site(), article("kept", { previousSlugs: ["/evil.example"] })),
      data(site(), article(":path*", { previousSlugs: ["old"] })),
      data(site(), withdrawn("a/../../b")),
    ];
    for (const bad of hostile) {
      expect(() => buildValues(indexSite(bad))).toThrow("is not a writing address");
    }
  });
});
