import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { template } from "@myblog/templates/margin-notes";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_FEATURES, type Features } from "../../../packages/site/src/features";
import {
  ALL_ON,
  article,
  data,
  image,
  item,
  profile,
} from "../../../packages/site/src/pages/sample";
import { encodeSite, type SiteData } from "../../../packages/site/src/site-data";

mock.module("@myblog/active-template", () => ({ template }));

const { documentSettings, framed, pageMetadata, show, siteMetadata, staticParams } = await import(
  "./view"
);
const { about, contact, home, notFound } = await import("../../../packages/site/src/pages/views");

const here = process.cwd();
const folders: string[] = [];

function release(value: SiteData): void {
  const app = mkdtempSync(join(tmpdir(), "web-view-"));
  folders.push(app);
  mkdirSync(join(app, ".site"));
  writeFileSync(join(app, ".site", "site.json"), encodeSite(value));
  process.chdir(app);
}

afterEach(() => process.chdir(here));
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const NOTHING: SiteData = { release: null, items: [], blobs: [] };
const settings = (features: Features = ALL_ON, changes: object = {}) =>
  item("site", "site", {
    name: "Sam's <site>",
    origin: "https://sam.example",
    language: "fr",
    features,
    templateId: "margin-notes",
    accent: "#f19a7e",
    colorMode: "light",
    chatOpener: "Ask me",
    ...changes,
  });

const html = (node: ReactNode, path = "/") =>
  renderToStaticMarkup(
    <AppRouterContext.Provider value={{} as never}>
      <PathnameContext.Provider value={path}>{node}</PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );

async function refused(work: Promise<unknown>): Promise<boolean> {
  try {
    await work;
    return false;
  } catch (error) {
    return (error as { digest?: string }).digest === "NEXT_HTTP_ERROR_FALLBACK;404";
  }
}

describe("show", () => {
  test("renders the page alone, for the layout's frame to hold", async () => {
    release(data(settings(), profile({ shortBio: "A short bio." })));
    const page = html(await show("about", "/about", about));
    expect(page).toContain("A short bio.");
    expect(page).not.toContain("<main");
    expect(page).not.toContain("site-header");
  });

  test("answers 404 for a page the release does not have", async () => {
    release(data(settings(DEFAULT_FEATURES)));
    expect(await refused(show("about", "/about", about))).toBe(true);
    expect(await refused(show("contact", "/contact", () => undefined))).toBe(true);
  });

  test("shows an empty contact page while the feature is on", async () => {
    release(data(settings()));
    expect(html(await show("contact", "/contact", contact))).toContain("<h1");
  });

  test("refuses data for a path the release does not serve", async () => {
    release(data(settings(), profile()));
    await expect(show("about", "/abuot", about)).rejects.toThrow("/abuot is not a live path");
  });

  test("lets the not-found page stand at no path", async () => {
    release(data(settings()));
    expect(html(await show("notFound", "", notFound, {}))).toContain("Page not found");
  });

  test("before the first release shows only what it is given", async () => {
    release(NOTHING);
    const welcome = { name: "My site", links: {}, articles: [], projects: [], now: {} };
    expect(html(await show("home", "/", home, welcome))).toContain("My site</h1>");
    expect(await refused(show("about", "/about", about))).toBe(true);
  });
});

describe("framed", () => {
  test("puts the released frame around any page and marks its address", async () => {
    release(data(settings(), profile({ shortBio: "A short bio." })));
    const page = html(await framed(await show("about", "/about", about)), "/about");
    expect(page).toContain('<main id="main"');
    expect(page).toContain("A short bio.");
    expect(page).toMatch(/aria-current="page"[^>]*href="\/about"/);
    expect(page).toContain("Sam&#x27;s &lt;site&gt;");
  });

  test("before the first release has a main landmark, no menu and no chat", async () => {
    release(NOTHING);
    const page = html(await framed(null));
    expect(page).toContain("<main");
    expect(page).not.toContain('aria-label="Primary"><ul class="nav-list"><li');
    expect(page).not.toContain("persona-launcher");
  });
});

describe("siteMetadata", () => {
  test("takes the name, address, feed and locale from the release", () => {
    release(data(settings()));
    expect(siteMetadata()).toEqual({
      metadataBase: new URL("https://sam.example"),
      title: "Sam's <site>",
      alternates: {
        canonical: "./",
        types: { "application/rss+xml": "https://sam.example/feed.xml" },
      },
      openGraph: { siteName: "Sam's <site>", type: "website", locale: "fr_FR" },
    });
  });

  test("names no feed while the feature is off, and has defaults before a release", () => {
    release(data(settings({ ...ALL_ON, rss: false })));
    expect(siteMetadata().alternates).toEqual({ canonical: "./" });
    release(NOTHING);
    expect(siteMetadata().title).toBe("My site");
    expect(documentSettings()).toEqual({ language: "en", colorMode: "dark" });
  });

  test("gives the document its released language and opening mode", () => {
    release(data(settings()));
    expect(documentSettings()).toEqual({ language: "fr", colorMode: "light" });
  });
});

describe("pageMetadata", () => {
  test("is final titles and descriptions, nothing for a path no page answers", () => {
    release(data(settings(), profile({ shortBio: "A short bio." })));
    expect(pageMetadata("/about")).toEqual({
      title: "About | Sam's <site>",
      description: "A short bio.",
    });
    expect(pageMetadata("/nope")).toEqual({});
    expect(pageMetadata("/search")).toEqual({
      title: "Search | Sam's <site>",
      robots: { index: false, follow: true },
    });
  });

  test("names an article's own picture, which replaces the generated card", () => {
    release(
      data(
        settings(),
        image("pic"),
        article("own", { share: { noindex: false, imageId: "pic" } }),
        article("plain"),
      ),
    );
    expect(pageMetadata("/writing/own").openGraph).toEqual({
      siteName: "Sam's <site>",
      type: "website",
      locale: "fr_FR",
      images: [
        {
          url: `https://sam.example/media/${"2".repeat(64)}-960.png`,
          width: 960,
          height: 540,
          alt: "A sample",
        },
      ],
    });
    expect(pageMetadata("/writing/plain")).not.toHaveProperty("openGraph");
  });
});

describe("staticParams", () => {
  test("lists what the release has, and nothing before one", () => {
    release(data(settings(), article("one")));
    expect(staticParams((index) => index.articles.map(({ slug }) => ({ slug })))).toEqual([
      { slug: "one" },
    ]);
    release(NOTHING);
    expect(staticParams(() => [{ slug: "never" }])).toEqual([]);
  });
});
