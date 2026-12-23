import { describe, expect, test } from "bun:test";
import type { BlockId, Doc, Inline } from "@myblog/blocks/model";
import * as fc from "fast-check";
import { DEFAULT_FEATURES } from "./features";
import { ITEM_KINDS, type ItemData, type ItemKind } from "./kinds";
import { parseItem } from "./parse";

const HASH = "a".repeat(64);
const SHA = "0123456789abcdef0123456789abcdef01234567";

const doc = (...content: Inline[]): Doc => ({
  version: 1,
  blocks: [{ id: "p1" as BlockId, type: "paragraph", content }],
});
const prose = doc({ type: "text", text: "Body." });

const article: Extract<ItemData["article"], { state: "published" }> = {
  state: "published",
  slug: "frozen-snapshots",
  previousSlugs: ["snapshots"],
  title: "Frozen snapshots",
  summary: "What a release copies.",
  tags: ["databases"],
  publishedOn: "2026-10-01",
  updatedOn: "2026-10-02",
  body: doc(
    { type: "note", noteId: "why" },
    { type: "note", noteId: "code" },
    { type: "link", href: "/about", content: [{ type: "note", noteId: "both" }] },
  ),
  notes: [
    { key: "why", kind: "text", content: [{ type: "text", text: "Because." }] },
    {
      key: "code",
      kind: "source",
      sourceKey: "main",
      content: [{ type: "text", text: "Compare the two reads." }],
      excerpt: "SELECT 1;",
    },
    {
      key: "both",
      kind: "compare",
      content: [{ type: "text", text: "Read them side by side." }],
      title: "Two runs",
      explanation: "They differ.",
      outputs: [
        { label: "Before", caption: "Old", text: "1\n\t2" },
        { label: "After", caption: "New", text: "3" },
      ],
    },
  ],
  sources: [
    {
      key: "main",
      owner: "someone",
      repo: "site",
      commit: SHA,
      path: "src/a.ts",
      lines: { start: 1, end: 4 },
      label: "The reader",
      primary: true,
    },
  ],
  updates: [
    {
      key: "first",
      date: "2026-10-02",
      blockId: "p1",
      kind: "correction",
      previous: "Old claim",
      current: "New claim",
      reason: "I was wrong",
      links: ["https://example.com/a", "/writing/a"],
    },
  ],
  session: { book: "A book", film: "A film", game: "A game", note: "Late" },
  share: { title: "Short", description: "Card text", imageId: "img-1", noindex: false },
  projects: ["site"],
};

const examples: { readonly [K in ItemKind]: ItemData[K] } = {
  article,
  unfinished: {
    slug: "a-try",
    title: "A try",
    question: "Does it hold?",
    status: "paused",
    lastTouched: "2026-09-01",
    nextExperiment: "Measure it",
    evidence: ["https://example.com/log"],
    project: "site",
    body: prose,
  },
  project: {
    slug: "site",
    title: "Site",
    summary: "This site.",
    description: "First.\n\nSecond.",
    status: "active",
    order: 0,
    featured: true,
    demoUrl: "https://example.com",
    repositoryUrl: "https://github.com/someone/site",
    language: "TypeScript",
    topics: ["web"],
    links: [{ label: "Docs", url: "https://example.com/docs" }],
  },
  shelf: {
    kind: "book",
    title: "A book",
    creator: "An author",
    url: "https://example.com/book",
    note: "Good",
    startedOn: "2026-01-02",
    finishedOn: "2026-02-03",
    order: 1,
  },
  resume: {
    kind: "role",
    title: "Engineer",
    organization: "A company",
    start: "2020-01",
    end: "present",
    description: "Built things.",
    evidence: [{ label: "Work", href: "/projects/site" }],
    order: 2,
    updatedOn: "2026-03-04",
  },
  resume_pdf: { blob: HASH },
  profile: {
    name: "A Person",
    shortBio: "Short.",
    longBio: "Long.\n\nLonger.",
    handles: [{ label: "GitHub", url: "https://github.com/someone" }],
    body: prose,
  },
  contact: { kind: "email", label: "Email", url: "mailto:a@example.com", order: 0 },
  fact: {
    label: "Works on",
    body: "Databases.",
    source: "profile",
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    effectiveTo: "2027-01-01T00:00:00.000Z",
  },
  voice: { voice: "plain", styleExamples: ["Short."], boundaries: "" },
  asset: { alt: "", caption: "A chart", variants: [{ width: 640, height: 480, blob: HASH }] },
  page: { slug: "privacy", title: "Privacy", body: prose },
  site: {
    name: "example.com",
    origin: "https://example.com",
    language: "en",
    features: DEFAULT_FEATURES,
    templateId: "margin-notes",
    accent: "#a0522d",
    colorMode: "dark",
    chatOpener: "Ask me about the writing.",
  },
};

const problemsOf = (kind: ItemKind, value: unknown): string[] => {
  const result = parseItem(kind, value);
  return result.ok ? [] : result.problems.map((problem) => problem.path);
};

type Path = readonly (string | number)[];

const set = (value: unknown, path: Path, next: unknown): unknown => {
  const [head, ...rest] = path;
  if (head === undefined) return next;
  const copy = (Array.isArray(value) ? [...value] : { ...(value as object) }) as Record<
    string | number,
    unknown
  >;
  copy[head] = set(copy[head], rest, next);
  return copy;
};

const pathsOf = (value: unknown, at: Path = []): Path[] => {
  if (typeof value !== "object" || value === null) return [at];
  return [
    at,
    ...Object.entries(value).flatMap(([key, child]) =>
      pathsOf(child, [...at, Array.isArray(value) ? Number(key) : key]),
    ),
  ];
};

describe("valid items", () => {
  for (const kind of ITEM_KINDS) {
    test(`${kind} parses back equal`, () => {
      const stored: unknown = JSON.parse(JSON.stringify(examples[kind]));
      expect(parseItem(kind, stored)).toEqual({ ok: true, data: examples[kind] as never });
    });
  }

  test("a withdrawn article carries only its slugs", () => {
    const value = { state: "withdrawn", slug: "gone", previousSlugs: [] };
    expect(parseItem("article", value)).toEqual({ ok: true, data: value as never });
  });
});

describe("hostile items", () => {
  const hostile: [ItemKind, string, Path, unknown, string?][] = [
    ["article", "unknown state", ["state"], "draft", "state"],
    ["article", "reserved slug", ["slug"], "feed"],
    ["article", "slug with a slash", ["slug"], "a/b"],
    ["article", "slug too long", ["slug"], "a".repeat(81)],
    ["article", "own slug as previous", ["previousSlugs"], ["frozen-snapshots"], "previousSlugs"],
    ["article", "repeated previous slug", ["previousSlugs"], ["a", "a"], "previousSlugs"],
    ["article", "blank title", ["title"], "  "],
    ["article", "title too long", ["title"], "a".repeat(201)],
    ["article", "control character in title", ["title"], "a\u0007b"],
    ["article", "lone surrogate", ["summary"], "\ud800"],
    ["article", "too many tags", ["tags"], Array(21).fill("a"), "tags"],
    ["article", "no such day", ["publishedOn"], "2026-02-30"],
    ["article", "month 13", ["publishedOn"], "2026-13-01"],
    ["article", "year before 1900", ["publishedOn"], "1899-01-01"],
    ["article", "updated before published", ["updatedOn"], "2026-09-30", "updatedOn"],
    ["article", "body that is no object", ["body"], "text", "body"],
    ["article", "unknown body key", ["body", "html"], "<p>", "body.html"],
    [
      "article",
      "script link in the body",
      ["body"],
      doc({ type: "link", href: "javascript:alert(1)", content: [] }),
      "body.blocks[0].content[0].href",
    ],
    ["article", "note that does not exist", ["notes", 0, "key"], "other", "body"],
    ["article", "note nobody cites", ["body"], prose, "notes[0].key"],
    ["article", "two notes with one key", ["notes", 1, "key"], "why", "notes"],
    ["article", "unknown note kind", ["notes", 0, "kind"], "html", "notes[0].kind"],
    ["article", "note kind from the prototype", ["notes", 0, "kind"], "toString", "notes[0].kind"],
    [
      "article",
      "note inside a note",
      ["notes", 0, "content"],
      [{ type: "note", noteId: "why" }],
      "notes[0].content",
    ],
    [
      "article",
      "script link in a note",
      ["notes", 0, "content"],
      [{ type: "link", href: "data:text/html,x", content: [] }],
      "notes[0].content[0].href",
    ],
    ["article", "note without its source", ["notes", 1, "sourceKey"], "no", "notes[1].sourceKey"],
    ["article", "one output", ["notes", 2, "outputs"], [], "notes[2].outputs"],
    [
      "article",
      "two sources with one key",
      ["sources", 1],
      { ...article.sources[0], primary: false },
      "sources",
    ],
    ["article", "two updates with one key", ["updates", 1], article.updates[0], "updates"],
    ["article", "uppercase note key", ["notes", 0, "key"], "Why", "notes[0].key"],
    ["article", "uppercase update key", ["updates", 0, "key"], "First", "updates[0].key"],
    ["article", "empty text note", ["notes", 0, "content"], [], "notes[0].content"],
    ["project", "unknown status", ["status"], "abandoned", "status"],
    ["resume", "unknown kind", ["kind"], "hobby", "kind"],
    ["article", "owner with a slash", ["sources", 0, "owner"], "a/b"],
    ["article", "repo ending .git", ["sources", 0, "repo"], "a.git"],
    ["article", "repo of two dots", ["sources", 0, "repo"], ".."],
    ["article", "short commit", ["sources", 0, "commit"], "abc"],
    ["article", "path that climbs", ["sources", 0, "path"], "a/../b"],
    ["article", "absolute path", ["sources", 0, "path"], "/etc/passwd"],
    ["article", "lines out of order", ["sources", 0, "lines"], { start: 4, end: 1 }],
    ["article", "two primary sources", ["sources", 1], { ...article.sources[0], key: "b" }],
    ["article", "unknown update kind", ["updates", 0, "kind"], "spin"],
    ["article", "script update link", ["updates", 0, "links", 0], "javascript:alert(1)"],
    ["article", "too many update links", ["updates", 0, "links"], Array(11).fill("/a")],
    ["article", "session title too long", ["session", "book"], "a".repeat(201)],
    ["article", "noindex as text", ["share", "noindex"], "no"],
    ["article", "linked project with a path", ["projects", 0], "../x"],
    ["unfinished", "unknown status", ["status"], "abandoned"],
    ["unfinished", "blank question", ["question"], ""],
    ["unfinished", "credentials in evidence", ["evidence", 0], "https://u:p@example.com"],
    ["project", "protocol relative demo", ["demoUrl"], "//evil.example"],
    ["project", "script repository", ["repositoryUrl"], "javascript:alert(1)"],
    ["project", "backslash link", ["links", 0, "url"], "/\\evil.example"],
    ["project", "negative order", ["order"], -1],
    ["project", "featured as number", ["featured"], 1],
    ["shelf", "unknown kind", ["kind"], "album"],
    ["shelf", "finished before started", ["finishedOn"], "2025-01-01", "finishedOn"],
    ["shelf", "data link", ["url"], "data:,x"],
    ["resume", "start of present", ["start"], "present"],
    ["resume", "month zero", ["end"], "2020-00"],
    ["resume", "script evidence", ["evidence", 0, "href"], "vbscript:x"],
    ["resume_pdf", "path for a hash", ["blob"], "../../etc/passwd"],
    [
      "profile",
      "too many handles",
      ["handles"],
      Array(11).fill({ label: "a", url: "https://example.com/a" }),
    ],
    ["profile", "plain http handle", ["handles", 0, "url"], "http://a.example", "handles[0].url"],
    ["profile", "mail handle", ["handles", 0, "url"], "mailto:a@example.com", "handles[0].url"],
    ["profile", "site path handle", ["handles", 0, "url"], "/about", "handles[0].url"],
    ["profile", "name too long", ["name"], "a".repeat(101)],
    ["contact", "unknown kind", ["kind"], "fax"],
    ["contact", "file link", ["url"], "file:///etc/passwd"],
    ["fact", "ends before it starts", ["effectiveTo"], "2025-01-01T00:00:00.000Z", "effectiveTo"],
    ["fact", "not an instant", ["effectiveFrom"], "yesterday"],
    ["voice", "example that is no string", ["styleExamples", 0], {}],
    ["asset", "no variants", ["variants"], []],
    ["asset", "two variants of one width", ["variants", 1], { width: 640, height: 1, blob: HASH }],
    ["asset", "zero width", ["variants", 0, "width"], 0],
    ["asset", "fractional height", ["variants", 0, "height"], 1.5],
    ["page", "blank title", ["title"], " "],
    ["site", "origin with a path", ["origin"], "https://example.com/blog"],
    ["site", "style injection in accent", ["accent"], "red;}body{display:none"],
    ["site", "markup in language", ["language"], 'en"><script>'],
    ["site", "unknown colour mode", ["colorMode"], "system"],
    ["site", "template id with a path", ["templateId"], "../x"],
    ["site", "feature as text", ["features", "chat"], "yes", "features.chat"],
    ["site", "features as a list", ["features"], [], "features"],
  ];

  const rows = hostile.map(
    ([kind, rule, path, next, expected = null]) => [kind, rule, path, next, expected] as const,
  );

  test.each(rows)("%s: %s", (kind, _rule, path, next, expected) => {
    const found = problemsOf(kind, set(examples[kind], path, next));
    expect(found.length).toBeGreaterThan(0);
    if (expected !== null) expect(found).toContain(expected);
  });

  test("a withdrawn article with a leftover title is refused", () => {
    const value = { state: "withdrawn", slug: "gone", previousSlugs: [], title: "Secret" };
    expect(problemsOf("article", value)).toEqual(["title"]);
  });

  test("a withdrawn article that lists its own slug as previous is refused", () => {
    const value = { state: "withdrawn", slug: "gone", previousSlugs: ["gone"] };
    expect(problemsOf("article", value)).toEqual(["previousSlugs"]);
  });

  test("an unknown feature key in stored site data is ignored", () => {
    const value = set(examples.site, ["features", "teleport"], true);
    expect(parseItem("site", value)).toEqual({ ok: true, data: examples.site });
  });

  test("a list of problems stops at the limit", () => {
    const value = set(examples.voice, ["styleExamples"], Array(1000).fill(1));
    expect(problemsOf("voice", value).length).toBeLessThanOrEqual(100);
  });

  test("a kind outside the table is a programming error", () => {
    expect(() => parseItem("toString" as ItemKind, {})).toThrow("unknown item kind");
  });
});

type DeepKeys<T> = T extends Doc | Inline
  ? never
  : T extends readonly (infer E)[]
    ? DeepKeys<E>
    : T extends object
      ? { [K in keyof T]-?: K | DeepKeys<NonNullable<T[K]>> }[keyof T]
      : never;

const PRIVATE_NAMES = [
  "hidden",
  "position",
  "private",
  "public",
  "published",
  "active",
  "audience",
  "generation",
  "version",
  "createdAt",
  "updatedAt",
  "approvedAt",
  "revokedAt",
  "expiresAt",
  "publishedAt",
  "uploadedAt",
  "activatedAt",
  "withdrawnAt",
  "fetchedAt",
  "lastVerifiedAt",
  "syncBatchId",
  "githubId",
  "repositoryId",
  "observedVisibility",
  "titleOverride",
  "summaryOverride",
  "isFork",
  "isArchived",
  "filename",
  "stars",
] as const;

type Leak = Extract<DeepKeys<ItemData[ItemKind]>, (typeof PRIVATE_NAMES)[number]>;

describe("private columns", () => {
  test("no item type names one", () => {
    const leaks: [Leak] extends [never] ? true : Leak = true;
    expect(leaks).toBe(true);
  });

  test("an item that carries one is refused, at any depth", () => {
    for (const kind of ITEM_KINDS) {
      const objects = pathsOf(examples[kind]).filter((path) => {
        const at = path.reduce<unknown>(
          (value, key) => (value as Record<string | number, unknown>)[key],
          examples[kind],
        );
        const inDoc = path.includes("body") || path.includes("features");
        return !inDoc && typeof at === "object" && at !== null && !Array.isArray(at);
      });
      for (const path of objects) {
        for (const name of PRIVATE_NAMES) {
          const value = set(examples[kind], [...path, name], 1);
          expect(problemsOf(kind, value).length).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe("no input makes parseItem throw", () => {
  const kind = fc.constantFrom(...ITEM_KINDS);

  test("any value", () => {
    fc.assert(
      fc.property(kind, fc.anything(), (name, value) => {
        expect(typeof parseItem(name, value).ok).toBe("boolean");
      }),
      { numRuns: 500 },
    );
  });

  test("a valid item with one part replaced, and a parsed result parses again", () => {
    const mutated = kind.chain((name) =>
      fc.tuple(
        fc.constant(name),
        fc.constantFrom(...pathsOf(examples[name])),
        fc.oneof(fc.jsonValue(), fc.anything()),
      ),
    );
    fc.assert(
      fc.property(mutated, ([name, path, next]) => {
        const result = parseItem(name, set(examples[name], path, next));
        if (result.ok) expect(parseItem(name, result.data)).toEqual(result);
      }),
      { numRuns: 3000 },
    );
  });
});
