import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import type { Live } from "../diff";
import { FEATURE_IDS, type Features, featureOf, isOn } from "../features";
import { feed, gonePaths, metadata, redirects, robots, sitemap } from "./discovery";
import {
  ALL_ON,
  article,
  data,
  doc,
  HASH,
  image,
  item,
  link,
  note,
  ORIGIN,
  para,
  profile,
  project,
  rendered,
  site,
  unfinished,
  withdrawn,
} from "./sample";
import { articleFilters, articleSlugs, mediaFiles, projectSlugs, resumePdf } from "./site";
import * as pages from "./views";

const TARGETS = [
  "/",
  "/about",
  "/privacy",
  "/writing",
  "/writing/one",
  "/writing/two",
  "/writing/old-one",
  "/writing/removed",
  "/writing/never",
  "/writing/by/topic/agents",
  "/writing/by/topic/nothing",
  "/writing/by/year/2026#top",
  `${ORIGIN}/writing/one`,
  "/projects",
  "/projects/tool",
  "/projects/absent?ref=1",
  "/shelf",
  "/unfinished",
  "/unfinished#unfinished-wip",
  "/resume",
  "/resume.pdf",
  "/contact",
  "/search",
  "/feed.xml",
  "/api/chat",
  "/nowhere",
  "/writing/../shelf",
  "/writing/one/",
  "https://elsewhere.test/page",
] as const;

type Shape = {
  readonly features: Features;
  readonly targets: readonly string[];
  readonly has: { readonly [name: string]: boolean };
};

const everything = Object.fromEntries(
  ["one", "two", "gone", "tool", "wip", "shelf", "resume", "pdf", "contact", "profile"].map((k) => [
    k,
    true,
  ]),
);

function build({ features, targets, has }: Shape): Live[] {
  const linked = () => doc(para("p", ...targets.map((href) => link(href, "x"))));
  const links = targets.map((url) => ({ label: "l", url }));
  return [
    site(features),
    image("pic"),
    ...(has.profile ? [profile({ handles: links, body: linked() })] : []),
    ...(has.one
      ? [
          article("one", {
            previousSlugs: ["old-one"],
            tags: ["Agents"],
            projects: ["tool"],
            body: doc(para("p", ...targets.map((href) => link(href, "x")), note("n"))),
            notes: [{ key: "n", kind: "text", content: targets.map((href) => link(href, "y")) }],
            updates: [
              {
                key: "u",
                date: "2026-04-01",
                blockId: "p",
                kind: "judgement",
                previous: "a",
                current: "b",
                reason: "c",
                links: targets,
              },
            ],
            session: { note: "n" },
          }),
        ]
      : []),
    ...(has.two ? [article("two", { body: linked(), publishedOn: "2025-01-01" })] : []),
    ...(has.gone ? [withdrawn("removed")] : []),
    ...(has.tool
      ? [
          project("tool", {
            links,
            demoUrl: "/shelf",
            repositoryUrl: "/writing/one",
            featured: true,
          }),
        ]
      : []),
    ...(has.wip ? [unfinished("wip", { evidence: targets, project: "tool", body: linked() })] : []),
    ...(has.shelf
      ? [item("shelf", "s", { kind: "book", title: "Book", url: targets[0] ?? "/", order: 0 })]
      : []),
    ...(has.resume
      ? [
          item("resume", "r", {
            kind: "role",
            title: "Role",
            evidence: targets.map((href) => ({ label: "l", href })),
            order: 0,
            updatedOn: "2026-01-01",
          }),
        ]
      : []),
    ...(has.pdf ? [item("resume_pdf", "pdf", { blob: HASH.pdf })] : []),
    ...(has.contact
      ? links.map((l, order) => item("contact", `c${order}`, { kind: "web", ...l, order }))
      : []),
    item("page", "privacy", { slug: "privacy", title: "Privacy", body: linked() }),
  ];
}

async function outputs(items: readonly Live[]) {
  const s = await pages.openSite(data(...items));
  if (!s) throw new Error("the sample has no site item");
  const filters = [{}, ...articleFilters(s.index)];
  const articlePages = articleSlugs(s.index).map((slug) => pages.article(s, slug));
  const unfinishedPage = pages.unfinished(s);
  const aboutPage = pages.about(s);
  const privacyPage = pages.privacy(s);
  const html = [
    ...articlePages.map((p) => (p ? rendered(p.body, p.notes, p.history?.entries) : "")),
    ...(unfinishedPage?.entries.map((e) => rendered(e.body)) ?? []),
    aboutPage ? rendered(aboutPage.body) : "",
    privacyPage.body ? rendered(privacyPage.body) : "",
  ].join("");
  const map = sitemap(s.index);
  return {
    s,
    values: {
      home: pages.home(s),
      articles: filters.map((filter) => pages.articles(s, filter)),
      article: articlePages,
      projects: pages.projects(s),
      project: projectSlugs(s.index).map((slug) => pages.project(s, slug)),
      shelf: pages.shelf(s),
      unfinished: unfinishedPage,
      about: aboutPage,
      resume: pages.resume(s),
      contact: pages.contact(s),
      search: pages.search(s),
      privacy: privacyPage,
      notFound: pages.notFound(s),
      frame: pages.frame(s),
      feed: feed(s.index),
      sitemap: map,
      robots: robots(s.index),
      metadata: map.map((entry) => metadata(s.index, entry.url.slice(ORIGIN.length))),
      redirects: redirects(s.index),
      gone: gonePaths(s.index),
      pdf: resumePdf(s.index),
    },
    html,
  };
}

function strings(value: unknown, found: string[] = []): string[] {
  if (typeof value === "string") found.push(value);
  else if (value instanceof Map) for (const entry of value.values()) strings(entry, found);
  else if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) strings(entry, found);
  }
  return found;
}

function addresses({ values, html }: { values: unknown; html: string }): string[] {
  const all = [
    ...strings(values),
    ...[...html.matchAll(/(?:href|src)="([^"]*)"/g)].map((m) => m[1] ?? ""),
  ];
  return all
    .map((value) => (value.startsWith(ORIGIN) ? value.slice(ORIGIN.length) || "/" : value))
    .filter((value) => /^\/(?!\/)[^\s]*$/.test(value));
}

const pathOf = (address: string) => address.split(/[?#]/)[0] ?? "";

describe("a switched-off feature", () => {
  const targets = TARGETS;
  const shape = (features: Features): Shape => ({ features, targets, has: everything });

  test("all of them on, the sample reaches what each one owns", async () => {
    const owners = new Set(
      addresses(await outputs(build(shape(ALL_ON)))).map((a) => featureOf(pathOf(a))),
    );
    for (const id of [
      "writing",
      "unfinished",
      "projects",
      "shelf",
      "resume",
      "search",
      "contact",
      "rss",
    ] as const) {
      expect(owners.has(id)).toBe(true);
    }
  });

  for (const off of FEATURE_IDS) {
    test(`${off} leaves no address it owns on any page`, async () => {
      const features = { ...ALL_ON, [off]: false };
      const result = await outputs(build(shape(features)));
      const leaked = addresses(result).filter((address) => {
        const owner = featureOf(pathOf(address));
        return owner !== undefined && !isOn(features, owner);
      });
      expect(leaked).toEqual([]);
      const { values } = result;
      expect(values.frame.widgets).toEqual({
        search: isOn(features, "search"),
        ...(isOn(features, "chat")
          ? {
              chat: {
                opener: "Ask me",
                contact: isOn(features, "contact"),
                search: isOn(features, "search"),
                writing: isOn(features, "writing"),
              },
            }
          : {}),
        newsletter: isOn(features, "newsletter"),
        stats: isOn(features, "stats"),
      });
      expect(values.article.every((page) => page?.comments === isOn(features, "comments"))).toBe(
        true,
      );
      expect(values.contact?.form ?? false).toBe(isOn(features, "contact_form"));
      if (off === "shelf") expect(values.home.now).toEqual({});
    });
  }
});

describe("no page links to a page the builders say does not exist", () => {
  async function broken(shape: Shape): Promise<string[]> {
    const result = await outputs(build(shape));
    const { s, values } = result;
    const moved = new Set(values.redirects.map((r) => r.from));
    const files = new Set(mediaFiles(s.index).map((file) => file.path));
    const answers = (path: string): boolean => {
      const [, first, second] = path.split("/");
      if (path === "/" || path === "/privacy" || path === "/sitemap.xml" || path === "/robots.txt")
        return true;
      if (path === "/about") return pages.about(s) !== undefined;
      if (path === "/writing") return pages.articles(s) !== undefined;
      if (path.startsWith("/writing/by/")) {
        const filter = articleFilters(s.index).find(
          (f) => path === `/writing/by/${f.segments.join("/")}`,
        );
        return filter !== undefined && pages.articles(s, filter) !== undefined;
      }
      if (first === "writing")
        return pages.article(s, second ?? "") !== undefined || moved.has(path);
      if (path === "/projects") return pages.projects(s) !== undefined;
      if (first === "projects") return pages.project(s, second ?? "") !== undefined;
      if (path === "/shelf") return pages.shelf(s) !== undefined;
      if (path === "/unfinished") return pages.unfinished(s) !== undefined;
      if (path === "/resume") return pages.resume(s) !== undefined;
      if (path === "/resume.pdf") return resumePdf(s.index) !== undefined;
      if (path === "/contact") return pages.contact(s) !== undefined;
      if (path === "/search") return pages.search(s) !== undefined;
      if (path === "/feed.xml") return feed(s.index) !== undefined;
      return files.has(path);
    };
    const withdrawnPaths = new Set(values.gone);
    const { gone: _, redirects: __, ...shown } = values;
    return addresses({ values: shown, html: result.html }).filter((address) => {
      const path = pathOf(address);
      return !answers(path) || withdrawnPaths.has(path);
    });
  }

  const flags = fc.record(
    Object.fromEntries(Object.keys(everything).map((k) => [k, fc.boolean()])),
  );
  const features = fc.record(
    Object.fromEntries(FEATURE_IDS.map((id) => [id, fc.boolean()])),
  ) as fc.Arbitrary<Features>;

  test("with every item live and every feature on", async () => {
    expect(await broken({ features: ALL_ON, targets: TARGETS, has: everything })).toEqual([]);
  });

  test("for any mix of features, items and links", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          features,
          has: flags,
          targets: fc.shuffledSubarray([...TARGETS], { minLength: 1, maxLength: 10 }),
        }),
        async (shape) => {
          expect(await broken(shape)).toEqual([]);
        },
      ),
      { numRuns: 150 },
    );
  }, 60_000);
});
