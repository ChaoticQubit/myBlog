import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { template } from "@myblog/templates/margin-notes";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_FEATURES, type Features } from "../../../packages/site/src/features";
import {
  ALL_ON,
  article,
  data,
  doc,
  heading,
  image,
  item,
  note,
  para,
  profile,
  project,
  text,
  unfinished,
  withdrawn,
} from "../../../packages/site/src/pages/sample";
import { filterPath, filterSegments, parseFilter } from "../../../packages/site/src/pages/site";
import { passagesOf } from "../../../packages/site/src/passages";
import { encodeSite, type SiteData } from "../../../packages/site/src/site-data";

mock.module("@myblog/active-template", () => ({ template }));

const { framed } = await import("../lib/view");

const here = process.cwd();
const folders: string[] = [];

function release(value: SiteData): void {
  const app = mkdtempSync(join(tmpdir(), "web-pages-"));
  folders.push(app);
  mkdirSync(join(app, ".site"));
  writeFileSync(join(app, ".site", "site.json"), encodeSite(value));
  process.chdir(app);
}

afterEach(() => process.chdir(here));
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const settings = (features: Features = ALL_ON) =>
  item("site", "site", {
    name: "Sample Site",
    origin: "https://example.com",
    language: "en",
    features,
    templateId: "margin-notes",
    accent: "#f19a7e",
    colorMode: "dark",
    chatOpener: "Ask me",
  });

const twice = doc(
  heading("h1", "Same heading"),
  para("p1", text("One."), note("n1")),
  heading("h2", "Same heading"),
  para("p2", text("Two.")),
);

const ITEMS = [
  settings(),
  profile({ shortBio: "A short bio.", longBio: "Long." }),
  article("first", {
    tags: ["Docs"],
    body: twice,
    notes: [{ key: "n1", kind: "text", content: [text("A note.")] }],
    updates: [
      {
        key: "u1",
        date: "2026-04-01",
        kind: "correction",
        previous: "Old",
        current: "New",
        reason: "Why",
        links: [],
        blockId: "p2",
      },
    ],
  }),
  article("second", { tags: ["Agents"], publishedOn: "2025-02-02" }),
  withdrawn("gone", ["gone-before"]),
  project("tool", { summary: "A tool.", description: "One.\n\nTwo." }),
  unfinished("alpha", { body: twice }),
  unfinished("beta", { body: twice }),
  item("shelf", "s1", { kind: "book", title: "A book", order: 0 }),
  item("resume", "r1", {
    kind: "role",
    title: "A role",
    order: 0,
    updatedOn: "2026-01-01",
    evidence: [],
  }),
  item("contact", "c1", {
    kind: "email",
    label: "Mail",
    url: "mailto:a@example.invalid",
    order: 0,
  }),
  item("page", "privacy", { slug: "privacy", title: "Privacy", body: twice }),
  image("pic"),
];

type Params = Record<string, string | string[]>;
type Page = {
  default: (props: { params: Promise<Params> }) => Promise<ReactNode>;
  generateMetadata?: (props: { params: Promise<Params> }) => unknown;
};

const PAGES: Readonly<Record<string, string>> = {
  "/": "./page",
  "/about": "./about/page",
  "/contact": "./contact/page",
  "/resume": "./resume/page",
  "/search": "./search/page",
  "/privacy": "./privacy/page",
  "/writing": "./writing/page",
  "/projects": "./projects/page",
  "/shelf": "./shelf/page",
  "/unfinished": "./unfinished/page",
};

async function open(file: string, params: Params = {}) {
  const page = (await import(file)) as Page;
  const props = { params: Promise.resolve(params) };
  return {
    meta: await page.generateMetadata?.(props),
    html: renderToStaticMarkup(
      <AppRouterContext.Provider value={{} as never}>
        {await framed(await page.default(props))}
      </AppRouterContext.Provider>,
    ),
  };
}

async function status(file: string, params: Params = {}): Promise<number> {
  try {
    await open(file, params);
    return 200;
  } catch (error) {
    if ((error as { digest?: string }).digest === "NEXT_HTTP_ERROR_FALLBACK;404") return 404;
    throw error;
  }
}

async function everyPage(): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const [path, file] of Object.entries(PAGES)) found.set(path, (await open(file)).html);
  for (const slug of ["first", "second"]) {
    found.set(`/writing/${slug}`, (await open("./writing/[slug]/page", { slug })).html);
  }
  found.set("/projects/tool", (await open("./projects/[slug]/page", { slug: "tool" })).html);
  const filter = ["topic", "docs"];
  found.set(
    "/writing/by/topic/docs",
    (await open("./writing/by/[...filter]/page", { filter })).html,
  );
  return found;
}

const idsOf = (html: string) => [...html.matchAll(/\sid="([^"]*)"/g)].map((match) => match[1]);

describe("every page of a release", () => {
  test("renders in the frame with one h1 and no id twice", async () => {
    release(data(...ITEMS));
    for (const [path, html] of await everyPage()) {
      expect(html, path).toContain('<main id="main"');
      expect(html.match(/<h1[\s>]/g), path).toHaveLength(1);
      const ids = idsOf(html);
      expect(
        ids.filter((id, at) => ids.indexOf(id) !== at),
        path,
      ).toEqual([]);
    }
  });

  test("holds every place a search passage links to", async () => {
    release(data(...ITEMS));
    const pages = await everyPage();
    const links = ITEMS.flatMap((entry) => passagesOf(entry)).map((passage) => passage.url);
    expect(links.length).toBeGreaterThan(8);
    for (const url of links) {
      const [path, anchor] = url.split("#");
      const html = pages.get(path as string);
      expect(html, url).toBeDefined();
      if (anchor) expect(idsOf(html as string), url).toContain(anchor);
    }
  });

  test("never prints a withdrawn article", async () => {
    release(data(...ITEMS));
    for (const [path, html] of await everyPage()) expect(html, path).not.toContain("gone");
  });

  test("answers 404 for an unknown or withdrawn address", async () => {
    release(data(...ITEMS));
    for (const slug of ["nope", "gone", "gone-before"]) {
      expect(await status("./writing/[slug]/page", { slug })).toBe(404);
    }
    expect(await status("./projects/[slug]/page", { slug: "nope" })).toBe(404);
    for (const filter of [
      ["year", "1999"],
      ["year", "26"],
      ["x", "y"],
      ["topic", "none"],
    ]) {
      expect(await status("./writing/by/[...filter]/page", { filter })).toBe(404);
    }
  });

  test("lists its dynamic addresses from the release", async () => {
    release(data(...ITEMS));
    const params = async (file: string) => (await import(file)).generateStaticParams() as Params[];
    expect(await params("./writing/[slug]/page")).toEqual([{ slug: "first" }, { slug: "second" }]);
    expect(await params("./projects/[slug]/page")).toEqual([{ slug: "tool" }]);
    const filters = (await params("./writing/by/[...filter]/page")).map((entry) =>
      (entry.filter as string[]).join("/"),
    );
    expect(filters).toContain("topic/docs/year/2026");
    expect(filters).not.toContain("topic/docs/year/2025");
  });

  test("reads a filter address back the way it writes one", () => {
    const filter = { topic: "agents", year: "2026" };
    expect(parseFilter(filterSegments(filter))).toEqual(filter);
    expect(filterPath({})).toBe("/writing");
  });

  test("takes titles from the release", async () => {
    release(data(...ITEMS));
    expect((await open("./writing/page")).meta).toEqual({ title: "Writing | Sample Site" });
    expect(
      (await open("./writing/by/[...filter]/page", { filter: ["topic", "docs"] })).meta,
    ).toEqual({ title: "Writing: Docs | Sample Site" });
    expect((await open("./projects/[slug]/page", { slug: "tool" })).meta).toEqual({
      title: "Project tool | Sample Site",
      description: "A tool.",
    });
    expect((await open("./writing/[slug]/page", { slug: "first" })).meta).toEqual({
      title: "Title of first | Sample Site",
      description: "Summary of first",
    });
  });
});

const OFF: Readonly<Record<string, keyof Features>> = {
  "/contact": "contact",
  "/resume": "resume",
  "/search": "search",
  "/writing": "writing",
  "/projects": "projects",
  "/shelf": "shelf",
  "/unfinished": "unfinished",
};

describe("a feature that is off", () => {
  test.each(Object.entries(OFF))("%s answers 404", async (path, feature) => {
    release(data(settings({ ...ALL_ON, [feature]: false }), profile()));
    expect(await status(PAGES[path] as string)).toBe(404);
  });

  test("takes its dynamic pages with it", async () => {
    release(data(settings(DEFAULT_FEATURES)));
    expect(await status("./writing/[slug]/page", { slug: "first" })).toBe(404);
    expect(await status("./projects/[slug]/page", { slug: "tool" })).toBe(404);
  });
});

describe("before the first release", () => {
  test("only the home page answers", async () => {
    release({ release: null, items: [], blobs: [] });
    expect(await status("./page")).toBe(200);
    for (const [path, file] of Object.entries(PAGES)) {
      if (path !== "/") expect(await status(file), path).toBe(404);
    }
  });
});
