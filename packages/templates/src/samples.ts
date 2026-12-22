import type { Block, BlockId, Doc, Inline } from "@myblog/blocks/model";
import { outline } from "@myblog/blocks/outline";
import type { Body, Day, PageData, ResolvedImage, SiteFrame } from "@myblog/site/pages";

export type Sample = { readonly site: SiteFrame; readonly pages: PageData };

const block = (id: string) => id as BlockId;

function body(blocks: readonly Block[], images: Body["images"] = {}): Body {
  const doc: Doc = { version: 1, blocks };
  return { doc, outline: outline(doc), images };
}

/**
 * Every field a page can receive, filled. `say` rewrites each string a reader sees,
 * so a test can plant hostile text in all of them.
 */
export function fullSample(say: (value: string) => string = (value) => value): Sample {
  const words = (value: string): Inline[] => [{ type: "text", text: say(value) }];
  const paragraph = (id: string, value: string): Block => ({
    id: block(id),
    type: "paragraph",
    content: words(value),
  });
  const day: Day = { iso: "2026-05-04", label: say("May 4, 2026") };
  const link = (label: string) => ({ label: say(label), href: "/about" });
  const external = (label: string) => ({
    label: say(label),
    href: "https://example.com/",
    external: true,
  });
  const image: ResolvedImage = {
    alt: say("A drawing"),
    caption: say("A caption"),
    variants: [{ width: 640, height: 360, src: "/media/sample-640.webp" }],
  };
  const article = {
    slug: "sample",
    href: "/writing/sample",
    title: say("A sample article"),
    summary: say("What the sample says"),
    date: day,
    tags: [say("agents")],
  };
  const articleBody = body(
    [
      { id: block("h1"), type: "heading", level: 2, content: words("The first part") },
      {
        id: block("p1"),
        type: "paragraph",
        content: [
          ...words("A claim"),
          { type: "note", noteId: "n1" },
          { type: "note", noteId: "n2" },
          { type: "note", noteId: "n3" },
          { type: "break" },
          { type: "link", href: "https://example.com/", content: words("a link") },
          { type: "text", text: say("marked"), marks: ["bold", "italic", "strike", "code"] },
        ],
      },
      {
        id: block("l1"),
        type: "list",
        style: "bullet",
        items: [{ content: words("A point"), children: [paragraph("p2", "Under the point")] }],
      },
      { id: block("t1"), type: "tasks", items: [{ checked: true, content: words("Done") }] },
      {
        id: block("q1"),
        type: "quote",
        cite: say("Someone"),
        children: [paragraph("p3", "Quoted")],
      },
      { id: block("c1"), type: "callout", tone: "tip", children: [paragraph("p4", "A tip")] },
      {
        id: block("k1"),
        type: "code",
        language: "ts",
        code: say("const a = 1;"),
        caption: say("One line"),
      },
      {
        id: block("i1"),
        type: "image",
        assetId: "asset",
        alt: say("A drawing"),
        size: "wide",
      },
      {
        id: block("tb1"),
        type: "table",
        align: ["left"],
        header: [words("Head")],
        rows: [[words("Cell")]],
      },
      {
        id: block("e1"),
        type: "embed",
        provider: "youtube",
        videoId: "dQw4w9WgXcQ",
        title: say("A video"),
      },
      { id: block("d1"), type: "divider" },
    ],
    { asset: image },
  );

  return {
    site: {
      name: say("Sample Person"),
      language: "en",
      accent: "#336699",
      colorMode: "dark",
      nav: [link("About")],
      activePath: "/about",
      feedHref: "/feed.xml",
      widgets: {
        search: true,
        chat: { opener: say("Ask me") },
        newsletter: true,
        stats: true,
      },
    },
    pages: {
      home: {
        name: say("Sample Person"),
        bio: say("Builds things"),
        links: {
          github: "https://example.com/g",
          linkedin: "https://example.com/l",
          contact: "/contact",
          resume: "/resume",
        },
        articles: [{ ...article, reference: { ...link("A project"), number: 1 } }],
        projects: [
          {
            slug: "tool",
            href: "/projects/tool",
            name: say("A tool"),
            blurb: say("Does one thing"),
            number: 1,
          },
        ],
        now: { book: say("A book"), film: say("A film"), game: say("A game") },
      },
      articles: {
        title: say("Writing"),
        topics: [{ ...link("agents"), current: true }],
        years: [{ ...link("2026"), current: false }],
        groups: [{ label: say("2026"), articles: [article] }],
      },
      article: {
        ...article,
        updated: day,
        body: articleBody,
        notes: [
          { id: "n1", number: 1, kind: "text", content: words("A side note") },
          {
            id: "n2",
            number: 2,
            kind: "source",
            content: words("Where it comes from"),
            label: say("The parser"),
            path: say("src/parse.ts"),
            lines: say("1-4"),
            shortSha: "abc1234",
            pinHref: "https://example.com/pin",
            commitHref: "https://example.com/commit",
            excerpt: say("parse()"),
          },
          {
            id: "n3",
            number: 3,
            kind: "compare",
            title: say("Two outputs"),
            explanation: say("Why they differ"),
            outputs: [
              { label: say("Before"), caption: say("The old one"), text: say("1") },
              { label: say("After"), caption: say("The new one"), text: say("2") },
            ],
          },
        ],
        session: {
          date: day,
          project: link("A project"),
          sources: [
            {
              label: say("The parser"),
              path: say("src/parse.ts"),
              lines: { start: 1, end: 4 },
              shortSha: "abc1234",
              fullSha: "abc1234abc1234abc1234abc1234abc1234abc12",
              pinHref: "https://example.com/pin",
              commitHref: "https://example.com/commit",
              primary: true,
            },
          ],
          book: say("A book"),
          film: say("A film"),
          game: say("A game"),
          note: say("A late night"),
        },
        history: {
          id: "history",
          latest: day,
          entries: [
            {
              id: "u1",
              anchor: "update-u1",
              kind: "correction",
              label: say("Correction"),
              date: day,
              previous: say("It was"),
              current: say("It is"),
              reason: say("I was wrong"),
              links: ["https://example.com/why"],
              passage: { blockId: "p1", href: "#p1", title: say("The claim") },
            },
          ],
        },
        share: {
          title: say("A sample article"),
          description: say("What the sample says"),
          image,
          noindex: false,
        },
        comments: true,
      },
      projects: {
        projects: [
          { slug: "tool", href: "/projects/tool", title: say("A tool"), summary: say("Small") },
        ],
      },
      project: {
        slug: "tool",
        title: say("A tool"),
        summary: say("Small"),
        facts: [say("Active"), say("TypeScript")],
        paragraphs: [say("It does one thing.")],
        links: [link("Source")],
        comments: true,
      },
      shelf: {
        groups: [
          {
            kind: "book",
            heading: say("Books"),
            entries: [
              {
                title: say("A book"),
                creator: say("An author"),
                href: "https://example.com/book",
                note: say("Good"),
                span: say("2026"),
              },
            ],
          },
        ],
      },
      unfinished: {
        entries: [
          {
            slug: "idea",
            title: say("An idea"),
            question: say("Does it work?"),
            status: "exploring",
            statusLabel: say("Exploring"),
            lastTouched: day,
            body: body([
              { id: block("h2"), type: "heading", level: 3, content: words("Where it stands") },
              paragraph("p5", "Half built"),
            ]),
            nextExperiment: say("Try it"),
            evidence: [link("A log")],
            projectHref: "/projects/tool",
          },
          {
            slug: "other",
            title: say("Another idea"),
            question: say("Why not?"),
            status: "paused",
            statusLabel: say("Paused"),
            lastTouched: day,
            body: body([paragraph("p6", "Waiting")]),
            evidence: [],
          },
        ],
      },
      about: {
        name: say("Sample Person"),
        shortBio: say("Builds things"),
        paragraphs: [say("A longer story.")],
        body: body([paragraph("p7", "More of it")]),
        handles: [external("code")],
      },
      resume: {
        name: say("Sample Person"),
        updated: day,
        sections: [
          {
            kind: "role",
            heading: say("Roles"),
            entries: [
              {
                title: say("Engineer"),
                organization: say("A company"),
                span: say("2020 to now"),
                description: say("Builds"),
                evidence: [link("A case")],
              },
            ],
          },
        ],
        pdfHref: "/resume.pdf",
      },
      contact: {
        links: [{ ...external("Email"), kind: "email" }],
        handles: [external("code")],
        form: true,
      },
      search: { browse: [link("Writing")] },
      privacy: { title: say("Privacy"), body: body([paragraph("p8", "Nothing is kept")]) },
      notFound: { writingHref: "/writing", searchHref: "/search" },
    },
  };
}

export const FULL_SAMPLE: Sample = fullSample();

/**
 * The least a live site can hand a template: no optional field and every list empty.
 */
export const EMPTY_SAMPLE: Sample = {
  site: {
    name: "N",
    language: "en",
    accent: "#000000",
    colorMode: "light",
    nav: [],
    activePath: "/",
    widgets: { search: false, newsletter: false, stats: false },
  },
  pages: {
    home: { name: "N", links: {}, articles: [], projects: [], now: {} },
    articles: { title: "T", topics: [], years: [], groups: [] },
    article: {
      slug: "a",
      href: "/writing/a",
      title: "T",
      summary: "S",
      tags: [],
      body: body([]),
      notes: [],
      share: { title: "T", description: "S", noindex: false },
      comments: false,
    },
    projects: { projects: [] },
    project: { slug: "p", title: "T", facts: [], paragraphs: [], links: [], comments: false },
    shelf: { groups: [] },
    unfinished: { entries: [] },
    about: { name: "N", paragraphs: [], body: body([]), handles: [] },
    resume: { name: "N", sections: [] },
    contact: { links: [], handles: [], form: false },
    search: { browse: [] },
    privacy: { title: "T" },
    notFound: {},
  },
};
