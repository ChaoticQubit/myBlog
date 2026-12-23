import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fromMarkdown } from "@myblog/blocks/from-markdown";
import { outline } from "@myblog/blocks/outline";
import { loadProfile } from "@myblog/content/about";
import { footnoteIdsOf, resolveNotes } from "@myblog/content/footnotes";
import { calendarDay } from "@myblog/content/frontmatter";
import { loadEssays } from "@myblog/content/load";
import { commitUrl, pinUrl, type SourcePin } from "@myblog/content/pin";
import { renderEssay } from "@myblog/content/render";
import { loadResume } from "@myblog/content/resume";
import { loadUnfinished } from "@myblog/content/unfinished";
import { resolveUpdates } from "@myblog/content/updates";
import type { Live } from "../diff";
import { toLive } from "../live";
import { feed, gonePaths, metadata, redirects, sitemap } from "./discovery";
import {
  article,
  data,
  doc,
  HASH,
  heading,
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
  text,
  unfinished,
  withdrawn,
} from "./sample";
import { articleFilters, articleSlugs, indexSite, mediaFiles, mediaPath, topicSlug } from "./site";
import * as pages from "./views";

const open = async (...items: readonly Live[]) => {
  const found = await pages.openSite(data(...items));
  if (!found) throw new Error("the sample has no site item");
  return found;
};
const index = (...items: readonly Live[]) => {
  const found = indexSite(data(...items));
  if (!found) throw new Error("the sample has no site item");
  return found;
};

describe("before the first release", () => {
  test("there is no site to build", async () => {
    const empty = { release: null, items: [], blobs: [] };
    expect(indexSite(empty)).toBeUndefined();
    expect(await pages.openSite(empty)).toBeUndefined();
  });
});

describe("a site with only settings and a profile", () => {
  test("every fixed page exists and is empty", async () => {
    const s = await open(site(), profile({ name: "Sam Sample" }));
    expect(pages.home(s)).toEqual({
      name: "Sam Sample",
      links: {},
      articles: [],
      projects: [],
      now: {},
    });
    expect(pages.articles(s)?.groups).toEqual([]);
    expect(pages.projects(s)?.projects).toEqual([]);
    expect(pages.shelf(s)?.groups).toEqual([]);
    expect(pages.unfinished(s)?.entries).toEqual([]);
    expect(pages.resume(s)).toEqual({ name: "Sam Sample", sections: [] });
    expect(pages.contact(s)).toEqual({ links: [], handles: [], form: true });
    expect(pages.about(s)?.name).toBe("Sam Sample");
    expect(pages.privacy(s)).toEqual({ title: "Privacy" });
    expect(pages.article(s, "nothing")).toBeUndefined();
    expect(pages.project(s, "nothing")).toBeUndefined();
    expect(sitemap(s.index).map((entry) => entry.url)).toEqual(
      ["/", "/writing", "/privacy", "/about", "/projects", "/shelf"].map((p) => `${ORIGIN}${p}`),
    );
  });

  test("without a profile there is no about page and the site name stands in", async () => {
    const s = await open(site());
    expect(pages.about(s)).toBeUndefined();
    expect(pages.home(s).name).toBe("Sample Site");
  });

  test("the home intro never links the résumé, as today's does not", async () => {
    const entry = item("resume", "r", {
      kind: "role",
      title: "A role",
      order: 0,
      updatedOn: "2026-01-01",
      evidence: [],
    });
    expect(pages.home(await open(site(), profile(), entry)).links).not.toHaveProperty("resume");
  });

  test("the frame carries the settings and the menu", async () => {
    const s = await open(site());
    const frame = pages.frame(s, "/writing");
    expect(frame.activePath).toBe("/writing");
    expect(frame.feedHref).toBe("/feed.xml");
    expect(frame.widgets).toEqual({
      search: true,
      chat: { opener: "Ask me" },
      newsletter: true,
      stats: true,
    });
    expect(frame.nav.map((entry) => entry.href)).toEqual(["/", "/writing", "/projects", "/shelf"]);
    const named = await open(site(), profile());
    expect(pages.frame(named, "/").nav.at(-1)?.href).toBe("/about");
  });
});

describe("articles", () => {
  const source = {
    key: "code",
    owner: "someone",
    repo: "tool",
    commit: "a".repeat(40),
    path: "docs/a note.md",
    lines: { start: 5, end: 5 },
    label: "The note",
    primary: true,
  };
  const items = () => [
    site(),
    profile(),
    project("tool"),
    image("pic"),
    article("first", {
      previousSlugs: ["older"],
      tags: ["Agents", "C++"],
      publishedOn: "2026-01-02",
      updatedOn: "2026-05-05",
      projects: ["gone-project", "tool"],
      sources: [source],
      notes: [
        { key: "second", kind: "text", content: [text("Second note")] },
        { key: "first", kind: "source", sourceKey: "code", excerpt: "x = 1" },
      ],
      updates: [
        {
          key: "late",
          date: "2026-04-01",
          blockId: "p",
          kind: "judgement",
          previous: "a",
          current: "b",
          reason: "c",
          links: ["/writing/older#top", "/writing/missing", "https://elsewhere.test/x"],
        },
        {
          key: "early",
          date: "2026-02-01",
          blockId: "lost",
          kind: "correction",
          previous: "a",
          current: "b",
          reason: "c",
          links: [],
        },
      ],
      body: doc(
        heading("h", "Where it starts"),
        para(
          "p",
          link("/writing/older#where-it-starts", "renamed"),
          text(" "),
          link("/writing/draft", "a draft"),
          text(" "),
          link(`${ORIGIN}/projects/tool`, "own origin"),
          note("first"),
          note("second"),
          note("first"),
        ),
        { id: "c", type: "code", language: "ts", code: "const a = 1;" },
        { id: "i", type: "image", assetId: "pic", alt: "A sample", size: "text" },
      ),
      share: { noindex: false, imageId: "pic", title: "Shared title" },
      session: { book: "A book" },
    }),
    article("second", { publishedOn: "2025-12-31", tags: ["agents"] }),
  ];

  test("notes are numbered as the text first cites them, with pin addresses", async () => {
    const page = pages.article(await open(...items()), "first");
    expect(page?.notes.map((n) => [n.id, n.number])).toEqual([
      ["first", 1],
      ["second", 2],
    ]);
    expect(page?.notes[0]).toMatchObject({
      kind: "source",
      lines: "5-5",
      shortSha: "aaaaaaa",
      pinHref: `https://github.com/someone/tool/blob/${"a".repeat(40)}/docs/a%20note.md?plain=1#L5`,
      commitHref: `https://github.com/someone/tool/commit/${"a".repeat(40)}`,
    });
  });

  test("updates are oldest first and point at the heading above their block", async () => {
    const page = pages.article(await open(...items()), "first");
    expect(page?.history?.entries.map((e) => e.anchor)).toEqual(["update_early", "update_late"]);
    expect(page?.history?.latest).toEqual({ iso: "2026-04-01", label: "Apr 1, 2026" });
    expect(page?.history?.entries[0]?.passage).toBeUndefined();
    expect(page?.history?.entries[1]?.passage).toEqual({
      blockId: "p",
      href: "#where-it-starts",
      title: "Where it starts",
    });
    expect(page?.history?.entries[1]?.links).toEqual([
      "/writing/first#top",
      "https://elsewhere.test/x",
    ]);
  });

  test("the body renders whole, with highlighting, images and only live links", async () => {
    const page = pages.article(await open(...items()), "first");
    if (!page) throw new Error("no page");
    const html = rendered(page.body, page.notes, page.history?.entries);
    expect(html).toContain('href="/writing/first#where-it-starts"');
    expect(html).toContain('href="/projects/tool"');
    expect(html).toContain("a draft");
    expect(html).not.toContain("/writing/draft");
    expect(html).toContain("tok-keyword");
    expect(page.body.highlights?.get("c" as never)?.length).toBe(1);
    expect(page.body.images.pic?.variants.map((v) => v.src)).toEqual([
      `/media/${HASH.small}-480.webp`,
      `/media/${HASH.large}-960.png`,
    ]);
  });

  test("dates, project, session and sharing", async () => {
    const s = await open(...items());
    const page = pages.article(s, "first");
    expect(page?.date).toEqual({ iso: "2026-01-02", label: "Jan 2, 2026" });
    expect(page?.updated?.iso).toBe("2026-05-05");
    expect(page?.session?.date?.label).toBe("January 2, 2026");
    expect(page?.session?.project).toEqual({ label: "tool", href: "/projects/tool" });
    expect(page?.session?.book).toBe("A book");
    expect(page?.share).toMatchObject({
      title: "Shared title",
      description: "Summary of first",
      noindex: false,
    });
    expect(page?.comments).toBe(true);
    expect(metadata(s.index, "/writing/first")).toMatchObject({
      title: "Shared title | Sample Site",
      canonical: `${ORIGIN}/writing/first`,
      image: { url: `${ORIGIN}/media/${HASH.large}-960.png`, width: 960, height: 540 },
    });
  });

  test("the index groups by year and keeps a filter only where it has articles", async () => {
    const s = await open(...items());
    const all = pages.articles(s);
    expect(all?.groups.map((g) => [g.label, g.articles.map((a) => a.slug)])).toEqual([
      ["2026", ["first"]],
      ["2025", ["second"]],
    ]);
    expect(all?.groups[0]?.articles[0]?.date?.label).toBe("Jan 2");
    expect(all?.topics.map((t) => t.label)).toEqual(["All", "Agents", "C++"]);
    const year = pages.articles(s, { year: "2025" });
    expect(year?.title).toBe("Writing: 2025");
    expect(year?.topics.map((t) => t.href)).toEqual([
      "/writing/by/year/2025",
      "/writing/by/topic/agents/year/2025",
      expect.stringMatching(/^\/writing\/by\/topic\/c-[0-9a-f]{8}$/),
    ]);
    expect(pages.articles(s, { year: "2000" })).toBeUndefined();
    expect(articleFilters(s.index).length).toBe(7);
    expect(articleSlugs(s.index)).toEqual(["first", "second"]);
  });

  test("renamed slugs redirect and withdrawn ones are gone", async () => {
    const s = await open(...items(), withdrawn("removed", ["removed-before"]));
    expect(redirects(s.index)).toEqual([{ from: "/writing/older", to: "/writing/first" }]);
    expect(gonePaths(s.index)).toEqual(["/writing/removed", "/writing/removed-before"]);
    expect(pages.article(s, "removed")).toBeUndefined();
    expect(pages.article(s, "older")).toBeUndefined();
    expect(JSON.stringify([feed(s.index), sitemap(s.index), pages.articles(s)])).not.toContain(
      "removed",
    );
  });

  test("a noindex article stays in the feed and leaves the sitemap", async () => {
    const s = await open(site(), article("hidden", { share: { noindex: true } }));
    expect(feed(s.index)?.entries.map((e) => e.url)).toEqual([`${ORIGIN}/writing/hidden`]);
    expect(sitemap(s.index).map((e) => e.url)).not.toContain(`${ORIGIN}/writing/hidden`);
    expect(metadata(s.index, "/writing/hidden")?.noindex).toBe(true);
  });
});

describe("matching today's addresses", () => {
  test("a pinned source links where today's pin helpers link", async () => {
    for (const path of ["src/a b.ts", "notes/#1.md"]) {
      for (const lines of [undefined, { start: 2, end: 9 }, { start: 3, end: 3 }]) {
        const pin = {
          owner: "someone",
          repo: "tool",
          commit: "b".repeat(40),
          path,
          label: "Source",
          primary: true,
          ...(lines ? { lines } : {}),
        };
        const s = await open(site(), article("a", { sources: [{ ...pin, key: "k" }] }));
        const old = { ...pin, id: "k" } as SourcePin;
        expect(pages.article(s, "a")?.session?.sources[0]).toMatchObject({
          pinHref: pinUrl(old),
          commitHref: commitUrl(old),
        });
      }
    }
  });

  test("topic addresses are the writing index's", () => {
    expect(["C++", "日本語", "Agents & Rust", "A B", "Agents"].map(topicSlug)).toEqual([
      "c-cedb1bac",
      "t-77710aed",
      "agents-rust-a76088df",
      "a-b-c8687a08",
      "agents",
    ]);
  });
});

describe("unfinished entries", () => {
  test("several documents on one page never repeat an id", async () => {
    const body = () =>
      doc(heading("h", "Same heading"), para("p", link("#same-heading", "up"), note("stray")));
    const s = await open(
      site(),
      unfinished("one", { body: body() }),
      unfinished("two", { body: body() }),
    );
    const entries = pages.unfinished(s)?.entries ?? [];
    const html = entries.map((entry) => rendered(entry.body)).join("");
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(["one--same-heading", "two--same-heading"]);
    expect(html).toContain('href="#one--same-heading"');
    expect(html).not.toContain("footnote");
  });
});

describe("time", () => {
  test("a day prints the same in any time zone", async () => {
    const before = process.env.TZ;
    try {
      for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
        process.env.TZ = zone;
        const s = await open(site(), article("a", { publishedOn: "2026-01-01" }));
        expect(pages.article(s, "a")?.date?.label).toBe("Jan 1, 2026");
      }
    } finally {
      process.env.TZ = before;
    }
  });
});

describe("invariants", () => {
  test("a draft cannot be read from a release, so no page filters for one", () => {
    expect(() => toLive("article", "a", { state: "draft", slug: "a" }, "0".repeat(64))).toThrow(
      "state",
    );
  });

  test("data a release can never hold stops the build", async () => {
    expect(() => index(site(), article("a"), article("b", { previousSlugs: ["a"] }))).toThrow(
      "slug",
    );
    expect(() =>
      index(
        site(),
        project("p"),
        item("project", "other", {
          slug: "p",
          title: "x",
          status: "active",
          order: 0,
          featured: false,
          topics: [],
          links: [],
        }),
      ),
    ).toThrow("slug");
    const day = await open(site(), article("a", { publishedOn: "2026-02-30" }));
    expect(() => pages.article(day, "a")).toThrow("calendar day");
    const cited = await open(site(), article("a", { body: doc(para("p", note("x"))) }));
    expect(() => pages.article(cited, "a")).toThrow("note x");
    const unsourced = await open(
      site(),
      article("a", {
        body: doc(para("p", note("x"))),
        notes: [{ key: "x", kind: "source", sourceKey: "no" }],
      }),
    );
    expect(() => pages.article(unsourced, "a")).toThrow("source no");
    const noImage = await open(
      site(),
      article("a", {
        body: doc({ id: "i", type: "image", assetId: "no", alt: "a", size: "text" }),
      }),
    );
    expect(() => pages.article(noImage, "a")).toThrow("image no");
    expect(() => mediaPath(HASH.pdf, 10, "application/pdf")).toThrow("image");
    expect(() =>
      mediaFiles(
        index(
          site(),
          item("asset", "a", {
            alt: "a",
            variants: [{ width: 1, height: 1, blob: "9".repeat(64) }],
          }),
        ),
      ),
    ).toThrow("blob");
  });

  test("two tags that would share one topic address stop the build", async () => {
    const s = await open(site(), article("a", { tags: ["C++"] }));
    const taken = pages.articles(s)?.topics[1]?.href.split("/").at(-1) ?? "";
    expect(() => index(site(), article("a", { tags: ["C++", taken] }))).toThrow("topic");
  });
});

describe("the fixtures give what today's helpers give", () => {
  const root = join(import.meta.dir, "../../../..");
  const env = { MYBLOG_CONTENT: "fixtures" };
  const essays = loadEssays({ root, env });

  const converted = (): Live[] => {
    const published = essays.published.map(({ front, body }) => {
      const { doc: document, notes: footnotes } = fromMarkdown(body);
      const anchors = outline(document).anchors;
      const blockAt = (anchor: string | undefined) =>
        [...anchors].find(([, found]) => found === anchor)?.[0];
      return article(front.slug, {
        previousSlugs: front.previousSlugs,
        title: front.title,
        summary: front.summary,
        tags: front.tags,
        publishedOn: calendarDay(front.date ?? "2026-01-01"),
        body: document,
        projects: front.projects,
        sources: front.session.sources.map((pin) => ({ ...pin, key: pin.id })),
        notes: [...footnotes].map(([key, content]) => {
          const typed = front.notes.find((candidate) => candidate.id === key);
          if (!typed) return { key, kind: "text" as const, content };
          if (typed.kind === "compare") {
            const { id: _, ...rest } = typed;
            return { ...rest, key, content };
          }
          return {
            key,
            kind: "source" as const,
            sourceKey: typed.source,
            content,
            ...(typed.excerpt ? { excerpt: typed.excerpt } : {}),
          };
        }),
        updates: front.updates.map((update) => {
          const blockId = blockAt(update.section);
          return {
            key: update.id,
            date: calendarDay(update.date),
            ...(blockId ? { blockId } : {}),
            kind: update.type,
            previous: update.previous,
            current: update.current,
            reason: update.reason,
            links: update.links,
          };
        }),
      });
    });
    const gone = withdrawn(
      "a-withdrawn-sample-essay",
      essays.withdrawn.filter((slug) => slug !== "a-withdrawn-sample-essay"),
    );
    return [site(), ...published, gone];
  };

  test("slugs, redirects, withdrawn addresses and feed order", async () => {
    const s = await open(...converted());
    expect(articleSlugs(s.index)).toEqual(essays.published.map((e) => e.front.slug));
    expect(redirects(s.index)).toEqual(
      [...essays.redirects].map(([old, live]) => ({
        from: `/writing/${old}`,
        to: `/writing/${live}`,
      })),
    );
    expect(gonePaths(s.index)).toEqual(essays.withdrawn.map((slug) => `/writing/${slug}`));
    expect(feed(s.index)?.entries.map((e) => e.date)).toEqual(
      essays.published.map((e) => calendarDay(e.front.date ?? "")),
    );
  });

  test("notes, anchors and updates of every essay", async () => {
    const s = await open(...converted());
    let sourceNotes = 0;
    for (const essay of essays.published) {
      const page = pages.article(s, essay.front.slug);
      if (!page) throw new Error(`no page for ${essay.front.slug}`);
      const old = await renderEssay(essay.body);
      expect([...page.body.outline.anchors.values()]).toEqual(old.headings.map((h) => h.id));
      const typed = resolveNotes(
        essay.front.notes,
        footnoteIdsOf(old.html),
        essay.front.session.sources,
      );
      for (const expected of typed) {
        const found = page.notes.find((n) => n.id === expected.id);
        const { id: _, source: __, ...fields } = expected as typeof expected & { source?: string };
        expect(found).toMatchObject(fields);
        if (expected.kind === "source") sourceNotes += 1;
      }
      expect(page.notes.map((n) => n.id)).toEqual(footnoteIdsOf(old.html));
      const updates = resolveUpdates(essay.front.updates, old.headings).updates;
      expect(page.history?.entries.map((e) => e.id) ?? []).toEqual(updates.map((u) => u.id));
      expect(page.history?.entries.map((e) => e.passage !== undefined) ?? []).toEqual(
        updates.map((u) => u.placed),
      );
      expect(rendered(page.body, page.notes, page.history?.entries)).toContain("<p");
    }
    expect(sourceNotes).toBeGreaterThan(0);
  });

  test("unfinished, résumé, about and privacy", async () => {
    const found = loadUnfinished({ root, env }).published;
    const resume = loadResume({ root, env });
    const about = loadProfile({ root, env });
    if (!resume) throw new Error("no fixture résumé");
    const s = await open(
      site(),
      profile({
        name: about.name ?? "x",
        handles: about.handles,
        ...(about.longBio ? { longBio: about.longBio } : {}),
        body: fromMarkdown(about.body).doc,
      }),
      project("troupekit"),
      item("page", "privacy", {
        slug: "privacy",
        title: "Privacy",
        body: fromMarkdown(readFileSync(join(root, "fixtures/privacy.md"), "utf8")).doc,
      }),
      ...found.map(({ front, body }) =>
        unfinished(front.slug, {
          title: front.title,
          question: front.question,
          status: front.status,
          lastTouched: front.lastTouched.slice(0, 10),
          evidence: front.evidence,
          ...(front.project ? { project: front.project } : {}),
          body: fromMarkdown(body).doc,
        }),
      ),
      ...resume.entries.map((entry, order) =>
        item("resume", `r${order}`, { ...entry, order, updatedOn: resume.updated }),
      ),
    );
    expect(pages.unfinished(s)?.entries.map((e) => e.slug)).toEqual(found.map((u) => u.front.slug));
    for (const entry of pages.unfinished(s)?.entries ?? []) rendered(entry.body);
    const page = pages.resume(s);
    expect(page?.updated?.label).toBe(resume.updated);
    expect(page?.sections.flatMap((x) => x.entries.map((e) => e.title)).sort()).toEqual(
      resume.entries.map((e) => e.title).sort(),
    );
    const aboutPage = pages.about(s);
    expect(aboutPage?.handles.map((h) => h.href)).toEqual(about.handles.map((h) => h.url));
    if (aboutPage) rendered(aboutPage.body);
    const privacy = pages.privacy(s);
    expect(privacy.body && rendered(privacy.body)).toContain("<p");
  });
});
