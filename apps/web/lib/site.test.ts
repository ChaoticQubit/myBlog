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
import {
  absoluteUrl,
  buildValues,
  escapeXml,
  realDataSource,
  renderFeed,
  SITE_ORIGIN,
} from "./site.ts";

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
  const items = [
    { slug: "old", title: "Old", summary: "Older one.", date: "2025-01-02" },
    {
      slug: "new",
      title: "New & <bold>",
      summary: "Newer one.",
      date: "2026-03-04",
    },
  ];

  test("lists items newest first with absolute permalinks and stable guids", () => {
    const xml = renderFeed(items);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml.indexOf("/writing/new")).toBeLessThan(xml.indexOf("/writing/old"));
    expect(xml).toContain("<link>https://armansinghal.com/writing/new</link>");
    expect(xml).toContain('<guid isPermaLink="true">https://armansinghal.com/writing/new</guid>');
    expect(xml).toContain("<title>New &amp; &lt;bold&gt;</title>");
    expect(xml).toContain("<pubDate>Wed, 04 Mar 2026 00:00:00 GMT</pubDate>");
    expect(xml).toContain("<lastBuildDate>Wed, 04 Mar 2026 00:00:00 GMT</lastBuildDate>");
  });

  test("is identical for identical input", () => {
    expect(renderFeed(items)).toBe(renderFeed([...items].reverse()));
  });

  test("renders a valid empty channel", () => {
    const xml = renderFeed([]);
    expect(xml).toContain("<channel>");
    expect(xml).not.toContain("<item>");
    expect(xml).not.toContain("lastBuildDate");
  });

  test("rejects an item whose date is not a calendar day", () => {
    expect(() =>
      renderFeed([{ slug: "x", title: "t", summary: "s", date: "yesterday" }]),
    ).toThrow();
  });

  test("rejects a slug that would not form a canonical path", () => {
    expect(() =>
      renderFeed([{ slug: "../x", title: "t", summary: "s", date: "2026-01-01" }]),
    ).toThrow();
  });
});

describe("realDataSource", () => {
  test("is true only for forced fixtures or a configured database", () => {
    expect(realDataSource({ MYBLOG_CONTENT: "fixtures" })).toBe(true);
    expect(realDataSource({ DATABASE_URL_WEB_READER: "postgres://x" })).toBe(true);
    expect(realDataSource({})).toBe(false);
    expect(realDataSource({ MYBLOG_CONTENT: "", DATABASE_URL_WEB_READER: "" })).toBe(false);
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
