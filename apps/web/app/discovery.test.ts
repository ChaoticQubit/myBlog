import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_FEATURES, type Features } from "../../../packages/site/src/features";
import { article, data, item, withdrawn } from "../../../packages/site/src/pages/sample";
import { encodeSite, type SiteData } from "../../../packages/site/src/site-data";
import { GET as getFeed } from "./feed.xml/route";
import robots from "./robots";
import sitemap from "./sitemap";
import EssayCard, { generateStaticParams } from "./writing/[slug]/opengraph-image";

const here = process.cwd();
const folders: string[] = [];

function inApp<T>(release: SiteData | undefined, work: (app: string) => T): T {
  const app = mkdtempSync(join(tmpdir(), "web-discovery-"));
  folders.push(app);
  if (release) {
    mkdirSync(join(app, ".site"));
    writeFileSync(join(app, ".site", "site.json"), encodeSite(release));
  }
  process.chdir(app);
  return work(app);
}

afterEach(() => process.chdir(here));
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const NOTHING: SiteData = { release: null, items: [], blobs: [] };
const hostile = (features: Features = { ...DEFAULT_FEATURES }) =>
  data(
    item("site", "site", {
      name: "Sam & <Sample>",
      origin: "https://a&b.example",
      language: "en",
      features,
      templateId: "margin-notes",
      accent: "#112233",
      colorMode: "dark",
      chatOpener: "Ask me",
    }),
    article("kept", { title: "</title><x>", previousSlugs: ["kept-before"] }),
    withdrawn("gone"),
  );

describe("feed.xml", () => {
  test("renders the released channel, escaped", async () => {
    const response = await inApp(hostile(), () => getFeed());
    expect(response.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
    const xml = await response.text();
    expect(xml).toContain("<title>Sam &amp; &lt;Sample&gt;</title>");
    expect(xml).toContain("<link>https://a&amp;b.example/writing/kept</link>");
    expect(xml).toContain("<title>&lt;/title&gt;&lt;x&gt;</title>");
    expect(xml).not.toContain("a&b");
    expect(xml).not.toContain("gone");
  });

  test("is not found when the feature is off or nothing is released", async () => {
    for (const release of [hostile({ ...DEFAULT_FEATURES, rss: false }), NOTHING]) {
      await expect(inApp(release, () => getFeed())).rejects.toMatchObject({
        digest: "NEXT_HTTP_ERROR_FALLBACK;404",
      });
    }
  });

  test("says the data step has not run when there is no data", async () => {
    await expect(inApp(undefined, () => getFeed())).rejects.toThrow(
      "The site data step has not run",
    );
  });
});

describe("sitemap.xml", () => {
  test("lists the released pages with escaped addresses", async () => {
    const entries = await inApp(hostile(), () => sitemap());
    const urls = entries.map((entry) => entry.url);
    expect(urls).toContain("https://a&amp;b.example/writing/kept");
    expect(urls.join()).not.toContain("a&b");
    expect(urls.join()).not.toContain("gone");
    expect(entries.find((entry) => entry.url.endsWith("/kept"))?.lastModified).toBe("2026-03-01");
  });

  test("is empty before the first release", async () => {
    expect(await inApp(NOTHING, () => sitemap())).toEqual([]);
  });
});

describe("robots.txt", () => {
  test("names the released address", async () => {
    expect(await inApp(hostile(), () => robots())).toEqual({
      rules: { userAgent: "*", allow: "/" },
      sitemap: "https://a&b.example/sitemap.xml",
      host: "https://a&b.example",
    });
  });

  test("names no address before the first release", async () => {
    expect(await inApp(NOTHING, () => robots())).toEqual({
      rules: { userAgent: "*", allow: "/" },
    });
  });
});

describe("essay cards", () => {
  test("are made for released essays only", async () => {
    expect(await inApp(hostile(), () => generateStaticParams())).toEqual([{ slug: "kept" }]);
    expect(await inApp(NOTHING, () => generateStaticParams())).toEqual([]);
    await expect(
      inApp(hostile(), () => EssayCard({ params: Promise.resolve({ slug: "gone" }) })),
    ).rejects.toThrow("no published essay has the slug gone");
  });
});
