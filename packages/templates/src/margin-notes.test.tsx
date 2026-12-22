import { describe, expect, test } from "bun:test";
import { highlightDoc } from "@myblog/blocks/highlight";
import type { BlockId, Doc } from "@myblog/blocks/model";
import type { PageData, ResolvedNote, SiteFrame } from "@myblog/site/pages";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { template } from "./margin-notes";
import { DEFAULT_TEMPLATE_ID, templateInfo } from "./registry";
import { EMPTY_SAMPLE, FULL_SAMPLE } from "./samples";

const router = {} as never;
const html = (node: ReactNode) =>
  renderToStaticMarkup(
    <AppRouterContext.Provider value={router}>{node}</AppRouterContext.Provider>,
  );
const frame = (site: SiteFrame) => html(<template.Frame site={site}>body</template.Frame>);
const home = (data: PageData["home"]) => html(template.pages.home(data));
const article = (data: PageData["article"]) => html(template.pages.article(data));

test("margin notes is the default and is not offered before every page is built", () => {
  expect(DEFAULT_TEMPLATE_ID).toBe("margin-notes");
  expect(templateInfo("margin-notes").pickable).toBe(false);
});

describe("Frame", () => {
  const site: SiteFrame = {
    ...EMPTY_SAMPLE.site,
    nav: [
      { label: "Home", href: "/" },
      { label: "Writing", href: "/writing" },
    ],
    activePath: "/writing/a",
  };

  test("marks the section the path is in", () => {
    const out = frame(site);
    expect(out).toContain('<a aria-current="page" href="/writing">');
    expect(out).toContain('<a href="/">Home</a>');
  });

  test("leaves out search and chat when they are off", () => {
    const out = frame(site);
    expect(out).not.toContain("search-dialog");
    expect(out).not.toContain("persona-launcher");
  });

  test("brings search and chat when they are on", () => {
    const out = frame({ ...site, widgets: FULL_SAMPLE.site.widgets });
    expect(out).toContain("search-dialog");
    expect(out).toContain("persona-launcher");
  });
});

describe("home", () => {
  test("prints the first tag only and links each reference to its project note", () => {
    const [first] = FULL_SAMPLE.pages.home.articles;
    if (!first) throw new Error("the full sample has an article");
    const out = home({
      ...FULL_SAMPLE.pages.home,
      articles: [
        {
          ...first,
          tags: ["alpha", "beta"],
          reference: { label: "A tool", href: "#project-tool", number: 1 },
        },
      ],
    });
    expect(out).toContain('<span class="essay-tag">alpha</span>');
    expect(out).not.toContain("beta");
    expect(out).toContain('aria-label="Project 1, A tool"');
    expect(out).toContain('<li id="project-tool" class="note">');
  });

  test("shows no link, list or margin for what the data does not hold", () => {
    const out = home(EMPTY_SAMPLE.pages.home);
    for (const absent of ["intro-links", "All writing", "Project index", "<aside"]) {
      expect(out).not.toContain(absent);
    }
  });
});

describe("article", () => {
  const data = FULL_SAMPLE.pages.article;

  test("stays one column without side material", () => {
    const out = article(EMPTY_SAMPLE.pages.article);
    expect(out).toContain("reading-layout reading-solo");
    for (const absent of ["session-jump", "<aside", "focus-toggle", "update-history"]) {
      expect(out).not.toContain(absent);
    }
  });

  test("puts the session in the margin and the history after the text", () => {
    const out = article(data);
    expect(out).toContain('<aside id="session" class="session-aside"');
    expect(out).toContain("focus-toggle");
    expect(out).toContain('<section id="history" class="update-history"');
    expect(out).toContain("Correction on 2026-05-04: read what changed");
    expect(out).toContain("Changed since publication: 1 update");
  });

  const bare: ResolvedNote = {
    id: "n1",
    number: 1,
    kind: "compare",
    title: "Two layouts",
    explanation: "Why",
    outputs: [
      { label: "A", caption: "a", text: "1" },
      { label: "B", caption: "b", text: "2" },
    ],
  };
  const cited = (note: ResolvedNote): PageData["article"] => ({
    ...EMPTY_SAMPLE.pages.article,
    body: {
      ...data.body,
      doc: {
        version: 1,
        blocks: [
          {
            id: "p1" as never,
            type: "paragraph",
            content: [{ type: "note", noteId: note.id }],
          },
        ],
      },
    },
    notes: [note],
  });

  test("marks the list entry of a note with no text of its own", () => {
    expect(article(cited(bare))).toContain("<p>Two layouts<del></del> <a");
  });

  test("renders a bare note under any id the parser accepts", () => {
    const id = `a_${"b".repeat(98)}`;
    expect(article(cited({ ...bare, id }))).toContain("Two layouts<del></del>");
  });

  test("lists the written text of a note that has one", () => {
    const out = article(cited({ ...bare, content: [{ type: "text", text: "Written" }] }));
    expect(out).toContain("<p>Written <a");
    expect(out).not.toContain("<del>");
  });
});

test("code is coloured when the page data carries its colours", async () => {
  const doc: Doc = {
    version: 1,
    blocks: [{ id: "c1" as BlockId, type: "code", language: "ts", code: "const a = 1;" }],
  };
  const page: PageData["article"] = {
    ...EMPTY_SAMPLE.pages.article,
    body: { ...EMPTY_SAMPLE.pages.article.body, doc, highlights: await highlightDoc(doc) },
  };
  const out = article(page);
  expect(out).toMatch(/<span class="[^"]*keyword[^"]*">const<\/span>/);
});
