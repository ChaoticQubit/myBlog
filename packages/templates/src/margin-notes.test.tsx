import { describe, expect, test } from "bun:test";
import { highlightDoc } from "@myblog/blocks/highlight";
import type { BlockId, Doc } from "@myblog/blocks/model";
import type { PageData, PageName, ResolvedNote, SiteFrame } from "@myblog/site/pages";
import {
  AppRouterContext,
  LayoutRouterContext,
} from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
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
const frame = (site: SiteFrame, path = "/", segment = "writing") =>
  html(
    <LayoutRouterContext.Provider
      value={
        { parentTree: ["", { children: [segment, {}] }], parentRenderTree: { data: {} } } as never
      }
    >
      <PathnameContext.Provider value={path}>
        <template.Frame site={site}>body</template.Frame>
      </PathnameContext.Provider>
    </LayoutRouterContext.Provider>,
  );
const home = (data: PageData["home"]) => html(template.pages.home(data));
const article = (data: PageData["article"]) => html(template.pages.article(data));

test("margin notes is the default and is offered to the owner", () => {
  expect(DEFAULT_TEMPLATE_ID).toBe("margin-notes");
  expect(templateInfo("margin-notes").pickable).toBe(true);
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

  const HOME = '<a aria-current="page" href="/">Home</a>';
  const WRITING = '<a aria-current="page" href="/writing">';

  test("marks the section the address is in, and home only on home", () => {
    const below = frame(site, "/writing/a");
    expect(below).toContain(WRITING);
    expect(below).toContain('<a href="/">Home</a>');
    expect(frame(site, "/writing")).toContain(WRITING);
    expect(frame(site, "/")).toContain(HOME);
    expect(frame(site, "/writings")).not.toContain("aria-current");
  });

  test("marks nothing on a not-found page, whatever address it answers", () => {
    for (const path of ["/_not-found", "/writing/gone", "/writing"]) {
      expect(frame(site, path, "/_not-found")).not.toContain("aria-current");
    }
  });

  test("refuses a menu item that is not a path on this site", () => {
    const nav = [{ label: "Away", href: "https://elsewhere.test/" }];
    expect(() => frame({ ...site, nav })).toThrow("a menu item is a path on this site");
  });

  test("presses the dark switch only on a site that opens dark", () => {
    expect(frame({ ...site, colorMode: "dark" })).toContain('aria-pressed="true"');
    expect(frame({ ...site, colorMode: "light" })).toContain('aria-pressed="false"');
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

const page = <Name extends PageName>(name: Name, data: PageData[Name]) =>
  html(template.pages[name](data));

describe("projects", () => {
  test("lists each project with its blurb, or says there are none", () => {
    const out = page("projects", FULL_SAMPLE.pages.projects);
    expect(out).toContain('<ul class="note-list">');
    expect(out).toContain('class="note-name"');
    expect(page("projects", EMPTY_SAMPLE.pages.projects)).toContain("No public projects yet.");
  });

  test("prints the facts on one line and only the parts a project has", () => {
    const data: PageData["project"] = {
      ...EMPTY_SAMPLE.pages.project,
      facts: ["active", "Rust"],
    };
    expect(page("project", data)).toContain("<p>active · Rust</p>");
    const bare = page("project", EMPTY_SAMPLE.pages.project);
    for (const absent of ["reading-summary", "<ul", "<p>"]) expect(bare).not.toContain(absent);
  });

  test("keeps a link that leaves the site from naming where it came from", () => {
    const out = page("project", {
      ...EMPTY_SAMPLE.pages.project,
      links: [
        { label: "Out", href: "https://example.com/" },
        { label: "In", href: "/writing" },
      ],
    });
    expect(out).toContain('<a href="https://example.com/" rel="noopener noreferrer">Out</a>');
    expect(out).toContain('<a href="/writing">In</a>');
  });

  test("stops on an address no page builder can produce", () => {
    const data: PageData["project"] = {
      ...EMPTY_SAMPLE.pages.project,
      links: [{ label: "Script", href: "javascript:alert(1)" }],
    };
    expect(() => page("project", data)).toThrow("not a link this site prints");
  });
});

describe("comments and the contact form", () => {
  test.each([
    ["article", EMPTY_SAMPLE.pages.article],
    ["project", EMPTY_SAMPLE.pages.project],
  ] as const)("leave no trace on the %s page yet", (name, data) => {
    expect(page(name, { ...data, comments: true })).toBe(page(name, { ...data, comments: false }));
  });

  test("leave no trace on the contact page yet", () => {
    const data = FULL_SAMPLE.pages.contact;
    expect(page("contact", { ...data, form: true })).toBe(
      page("contact", { ...data, form: false }),
    );
  });
});

describe("shelf", () => {
  test("links a title only when the data holds an address", () => {
    const out = page("shelf", {
      groups: [
        {
          kind: "book",
          heading: "Reading",
          entries: [
            { title: "Linked", href: "https://example.com/b", span: "Now" },
            { title: "Plain", span: "Finished 2026-01-01" },
          ],
        },
      ],
    });
    expect(out).toContain('rel="noopener noreferrer">Linked</a>');
    expect(out).toContain('<span class="shelf-log-title">Plain</span>');
    expect(out).toContain('aria-labelledby="shelf-book"');
  });

  test("says when nothing is on it", () => {
    expect(page("shelf", EMPTY_SAMPLE.pages.shelf)).toContain("Nothing on the shelf yet.");
  });
});

describe("unfinished", () => {
  const data = FULL_SAMPLE.pages.unfinished;

  test("gives each entry the id search passages link to", () => {
    const out = page("unfinished", data);
    for (const entry of data.entries) {
      expect(out).toContain(`<h2 id="unfinished-${entry.slug}" class="unfinished-title">`);
    }
    expect(data.entries.length).toBeGreaterThan(0);
  });

  test("leaves out the project link, evidence and body an entry does not have", () => {
    const [first] = data.entries;
    if (!first) throw new Error("the full sample has an entry");
    const { nextExperiment, projectHref, ...rest } = first;
    const out = page("unfinished", {
      entries: [{ ...rest, evidence: [], body: EMPTY_SAMPLE.pages.article.body }],
    });
    for (const absent of [
      "unfinished-next",
      "unfinished-project",
      "unfinished-evidence",
      "unfinished-body",
    ]) {
      expect(out).not.toContain(absent);
    }
  });

  test("says when nothing is shared", () => {
    expect(page("unfinished", EMPTY_SAMPLE.pages.unfinished)).toContain(
      "Nothing is shared here yet.",
    );
  });
});

describe("résumé and contact with no entries", () => {
  test("show a plain sentence instead of an empty page", () => {
    const resume = page("resume", EMPTY_SAMPLE.pages.resume);
    expect(resume).toContain("Nothing is listed here yet.");
    for (const absent of ["Updated", "resume-section", "resume-download"]) {
      expect(resume).not.toContain(absent);
    }
    const contact = page("contact", EMPTY_SAMPLE.pages.contact);
    expect(contact).toContain("No contact details are shared here yet.");
    expect(contact).not.toContain("<ul");
  });

  test("keep the sentence off a page that has entries", () => {
    expect(page("resume", FULL_SAMPLE.pages.resume)).not.toContain("Nothing is listed");
    expect(page("contact", FULL_SAMPLE.pages.contact)).not.toContain("No contact details");
  });

  test("give each résumé section the id search passages link to", () => {
    for (const section of FULL_SAMPLE.pages.resume.sections) {
      expect(page("resume", FULL_SAMPLE.pages.resume)).toContain(
        `<h2 id="resume-${section.kind}">`,
      );
    }
  });
});

describe("privacy and not found", () => {
  test("says so when no statement is published", () => {
    expect(page("privacy", { title: "Privacy" })).toContain(
      "A privacy statement has not been published on this site yet.",
    );
  });

  test("offers only the places that are live", () => {
    const out = page("notFound", {});
    expect(out).toContain('Go <a href="/">home</a>.');
    for (const absent of ["writing", "search"]) expect(out).not.toContain(absent);
    expect(page("notFound", { searchHref: "/search" })).toContain(
      'Go <a href="/">home</a>, or <a href="/search">search</a> the site.',
    );
  });
});
