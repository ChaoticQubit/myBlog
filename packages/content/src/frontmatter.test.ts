import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  calendarDay,
  FrontMatterError,
  firstHeading,
  MAX_FRONT_MATTER_CHARS,
  MAX_SOURCE_CHARS,
  normalizeDate,
  parseFrontMatter,
} from "./frontmatter";
import { pinUrl } from "./pin";

const FIXTURE = join(import.meta.dir, "../../../fixtures/essays/where-does-an-agent-wake-up.md");
const SPEC_URL =
  "https://github.com/ChaoticQubit/troupekit/blob/530398b55ea0a82d34f536fed7d9ca768bbbf490/crates/troupekit/examples/kill_resume.rs#L180-L186";
const SHA = "530398b55ea0a82d34f536fed7d9ca768bbbf490";

const DRAFT = `---
title: "T"
slug: "t"
summary: "S"
---

body
`;

function withExtra(extra: string, base = DRAFT): string {
  return base.replace("---\n\nbody", `${extra}\n---\n\nbody`);
}

function fieldOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof FrontMatterError) return error.field;
    throw error;
  }
  throw new Error("expected a FrontMatterError");
}

describe("parseFrontMatter", () => {
  test("parses the fixture and its primary pin url", () => {
    const { front, body } = parseFrontMatter(readFileSync(FIXTURE, "utf8"));
    expect(front.title).toBe("Where does an agent wake up?");
    expect(front.slug).toBe("where-does-an-agent-wake-up");
    expect(front.tags).toEqual(["agents", "rust", "durability"]);
    expect(front.status).toBe("published");
    expect(front.date).toBe("2026-12-12T00:00:00.000Z");
    expect(front.projects).toEqual(["troupekit"]);
    expect(front.session.book).toBe("The Dispossessed");
    expect(front.session.film).toBe("After Yang");
    expect(front.unknownKeys).toEqual([]);
    const primary = front.session.sources.find((source) => source.primary);
    if (primary === undefined) throw new Error("fixture must have a primary pin");
    expect(pinUrl(primary)).toBe(SPEC_URL);
    expect(body).toContain("Sample essay");
    expect(body).not.toContain("slug:");
  });

  test("defaults to draft with empty lists", () => {
    const { front } = parseFrontMatter(DRAFT);
    expect(front.status).toBe("draft");
    expect(front.tags).toEqual([]);
    expect(front.projects).toEqual([]);
    expect(front.previousSlugs).toEqual([]);
    expect(front.updates).toEqual([]);
    expect(front.session).toEqual({ sources: [] });
  });

  test("lists unknown keys at every level instead of dropping them", () => {
    const source = withExtra(
      [
        "mood: odd",
        "session:",
        "  weather: wet",
        "  sources:",
        "    - id: a",
        "      repository: o/r",
        `      commit: "${SHA}"`,
        "      path: a.rs",
        "      label: l",
        "      kind: demo",
        "updates:",
        "  - id: u",
        "    date: 2026-01-02",
        "    type: correction",
        "    previous: p",
        "    current: c",
        "    reason: r",
        "    trigger: x",
      ].join("\n"),
    );
    expect(parseFrontMatter(source).front.unknownKeys).toEqual([
      "mood",
      "session.weather",
      "session.sources.kind",
      "updates.trigger",
    ]);
  });

  test("names the field of an invalid value", () => {
    expect(fieldOf(() => parseFrontMatter(DRAFT.replace('slug: "t"', 'slug: "Bad Slug"')))).toBe(
      "slug",
    );
    expect(fieldOf(() => parseFrontMatter(DRAFT.replace('summary: "S"\n', "")))).toBe("summary");
    expect(fieldOf(() => parseFrontMatter(withExtra("status: gone")))).toBe("status");
    expect(fieldOf(() => parseFrontMatter(withExtra("tags: [a, 3]")))).toBe("tags");
    expect(fieldOf(() => parseFrontMatter(withExtra("projects: [Not A Slug]")))).toBe("projects");
    expect(fieldOf(() => parseFrontMatter(withExtra("session: nope")))).toBe("session");
  });

  test("names the source and pin field of a bad pin", () => {
    const bad = withExtra(
      "session:\n  sources:\n    - id: a\n      repository: o/r\n      commit: abc\n      path: a.rs\n      label: l",
    );
    expect(() => parseFrontMatter(bad)).toThrow("session.sources[0]");
    expect(() => parseFrontMatter(bad)).toThrow("pin.commit");
  });

  test("allows one primary source and unique source ids", () => {
    const pin = (id: string, primary: boolean) =>
      `    - id: ${id}\n      primary: ${primary}\n      repository: o/r\n      commit: "${SHA}"\n      path: a.rs\n      label: l`;
    const two = (a: string, b: string) => withExtra(`session:\n  sources:\n${a}\n${b}`);
    expect(() => parseFrontMatter(two(pin("a", true), pin("b", true)))).toThrow("only one");
    expect(() => parseFrontMatter(two(pin("a", false), pin("a", false)))).toThrow("its own id");
    expect(
      parseFrontMatter(two(pin("a", true), pin("b", false))).front.session.sources,
    ).toHaveLength(2);
  });

  test("copies book, film and game values and an optional note", () => {
    const { front } = parseFrontMatter(
      withExtra('session:\n  book: "B"\n  film: "F"\n  game: "G"\n  note: "N"'),
    );
    expect(front.session).toEqual({ sources: [], book: "B", film: "F", game: "G", note: "N" });
    expect(fieldOf(() => parseFrontMatter(withExtra('session:\n  book: ""')))).toBe("session.book");
  });

  test("rejects malformed YAML", () => {
    expect(() => parseFrontMatter("---\ntitle: [unclosed\n---\n\nbody")).toThrow("not valid YAML");
  });

  test("rejects duplicate keys and missing front matter", () => {
    expect(() => parseFrontMatter(DRAFT.replace('slug: "t"', 'slug: "t"\nslug: "u"'))).toThrow();
    expect(() => parseFrontMatter("no front matter")).toThrow("missing");
  });

  test("rejects custom YAML tags and merge keys", () => {
    expect(() => parseFrontMatter(withExtra("tags: !!js/function 'x'"))).toThrow("YAML");
    expect(() => parseFrontMatter(withExtra("mood: !custom boom"))).toThrow("YAML");
    const merged = withExtra("base: &b {x: 1}\nmore:\n  <<: *b");
    expect(parseFrontMatter(merged).front.unknownKeys).toEqual(["base", "more"]);
  });

  test("rejects oversized input and an oversized front matter block", () => {
    expect(() => parseFrontMatter(`${DRAFT}${"a".repeat(MAX_SOURCE_CHARS)}`)).toThrow("exceeds");
    const big = withExtra(`mood: "${"a".repeat(MAX_FRONT_MATTER_CHARS)}"`);
    expect(fieldOf(() => parseFrontMatter(big))).toBe("block");
  });

  test("rejects an alias bomb", () => {
    const refs = Array.from({ length: 30 }, () => "*a").join(", ");
    const bomb = `---\ntitle: &a "x"\nslug: t\nsummary: s\ntags: [${refs}]\n---\n\nbody`;
    expect(() => parseFrontMatter(bomb)).toThrow();
  });

  test("handles CRLF line endings and a byte order mark", () => {
    const { front } = parseFrontMatter(`\uFEFF${DRAFT.replaceAll("\n", "\r\n")}`);
    expect(front.slug).toBe("t");
  });

  test("keeps Unicode titles, tags and summaries", () => {
    const source = `---\ntitle: "Dónde despierta 日本語 \u{1F600}"\nslug: t\nsummary: "Résumé ünïcode"\ntags: [café, 猫]\n---\n\nx`;
    const { front } = parseFrontMatter(source);
    expect(front.title).toBe("Dónde despierta 日本語 \u{1F600}");
    expect(front.tags).toEqual(["café", "猫"]);
  });
});

describe("title fallback", () => {
  const NO_TITLE = "---\nslug: my-essay\nsummary: S\n---\n\n";

  test("prefers the metadata title", () => {
    const source = `---\ntitle: Meta\nslug: my-essay\nsummary: S\n---\n\n# Heading\n`;
    expect(parseFrontMatter(source, { filename: "other.md" }).front.title).toBe("Meta");
  });

  test("then the first level one heading, skipping code fences", () => {
    const body = "```\n# not a heading\n```\n\n# Real *one*\n\n# Second\n";
    expect(parseFrontMatter(`${NO_TITLE}${body}`, { filename: "f.md" }).front.title).toBe(
      "Real *one*",
    );
  });

  test("then the file name", () => {
    const parsed = parseFrontMatter(`${NO_TITLE}no heading`, { filename: "dir/my-essay.md" });
    expect(parsed.front.title).toBe("my essay");
  });

  test("fails naming title when nothing is available", () => {
    expect(fieldOf(() => parseFrontMatter(`${NO_TITLE}no heading`))).toBe("title");
  });

  test("firstHeading ignores deeper headings and closing hashes", () => {
    expect(firstHeading("## two\n\n# One ##\n")).toBe("One");
    expect(firstHeading("plain")).toBeUndefined();
  });
});

describe("dates", () => {
  test("accepts a calendar day and normalises it to midnight UTC", () => {
    expect(normalizeDate("2026-12-12", "date")).toBe("2026-12-12T00:00:00.000Z");
    expect(calendarDay("2026-12-12T00:00:00.000Z")).toBe("2026-12-12");
  });

  test("normalises an explicit offset to UTC", () => {
    expect(normalizeDate("2026-12-12T23:30:00-05:00", "date")).toBe("2026-12-13T04:30:00.000Z");
    expect(normalizeDate("2026-12-12T09:30:00Z", "date")).toBe("2026-12-12T09:30:00.000Z");
    expect(normalizeDate("2026-12-12T09:30:00+05:30", "date")).toBe("2026-12-12T04:00:00.000Z");
  });

  test("accepts a leap day only in a leap year", () => {
    expect(normalizeDate("2028-02-29", "date")).toBe("2028-02-29T00:00:00.000Z");
    expect(() => normalizeDate("2026-02-29", "date")).toThrow("real calendar date");
  });

  test("rejects impossible days and months as field errors, never a RangeError", () => {
    for (const bad of ["2026-02-30", "2026-13-01", "2026-00-10", "2026-04-31", "2026-12-00"]) {
      expect(() => normalizeDate(bad, "date")).toThrow(FrontMatterError);
    }
  });

  test("rejects a time with no timezone and impossible times", () => {
    expect(() => normalizeDate("2026-12-12T09:30:00", "date")).toThrow("timezone");
    expect(() => normalizeDate("2026-12-12T25:00:00Z", "date")).toThrow("time of day");
    expect(() => normalizeDate("2026-12-12T09:30:00+99:00", "date")).toThrow("offset");
  });

  test("rejects other shapes and out of range years", () => {
    for (const bad of ["12/12/2026", "2026-1-1", "yesterday", "", "0099-01-01", "3001-01-01"]) {
      expect(() => normalizeDate(bad, "date")).toThrow(FrontMatterError);
    }
    expect(() => normalizeDate(20261212, "date")).toThrow("YYYY-MM-DD");
  });

  test("a public essay needs a date and updated may not precede it", () => {
    expect(fieldOf(() => parseFrontMatter(withExtra("status: published")))).toBe("date");
    expect(fieldOf(() => parseFrontMatter(withExtra("status: withdrawn")))).toBe("date");
    const early = withExtra("date: 2026-05-02\nupdated: 2026-05-01");
    expect(fieldOf(() => parseFrontMatter(early))).toBe("updated");
    const ok = parseFrontMatter(withExtra("date: 2026-05-02\nupdated: 2026-05-03T10:00:00Z"));
    expect(ok.front.updated).toBe("2026-05-03T10:00:00.000Z");
  });

  test("names the date field when an essay has 2026-02-30", () => {
    expect(fieldOf(() => parseFrontMatter(withExtra("date: 2026-02-30")))).toBe("date");
    expect(fieldOf(() => parseFrontMatter(withExtra("date: 2026-13-01")))).toBe("date");
  });
});

describe("slugs and updates", () => {
  test("validates previous_slugs and projects as slugs", () => {
    const { front } = parseFrontMatter(
      withExtra("previous_slugs: [old-one, old-two]\nprojects: [a]"),
    );
    expect(front.previousSlugs).toEqual(["old-one", "old-two"]);
    expect(fieldOf(() => parseFrontMatter(withExtra("previous_slugs: [t]")))).toBe(
      "previous_slugs",
    );
    expect(fieldOf(() => parseFrontMatter(withExtra("previous_slugs: [a, a]")))).toBe(
      "previous_slugs",
    );
    expect(fieldOf(() => parseFrontMatter(withExtra("previous_slugs: [Bad]")))).toBe(
      "previous_slugs",
    );
  });

  const update = (lines: string[]) => withExtra(`updates:\n  - ${lines.join("\n    ")}`);
  const GOOD = [
    "id: restart-claim",
    "date: 2026-03-04",
    "section: a-question",
    "type: judgement",
    'previous: "I thought X."',
    'current: "I now think Y."',
    'reason: "A reader found a counter example."',
    "links: [https://example.com/x, /writing/other]",
  ];

  test("parses a dated change of mind", () => {
    const { front } = parseFrontMatter(update(GOOD));
    expect(front.updates).toEqual([
      {
        id: "restart-claim",
        date: "2026-03-04T00:00:00.000Z",
        section: "a-question",
        type: "judgement",
        previous: "I thought X.",
        current: "I now think Y.",
        reason: "A reader found a counter example.",
        links: ["https://example.com/x", "/writing/other"],
      },
    ]);
  });

  test("an update with no section applies to the whole article", () => {
    const lines = GOOD.filter((line) => !line.startsWith("section"));
    expect(parseFrontMatter(update(lines)).front.updates[0]?.section).toBeUndefined();
  });

  test("names the bad update field", () => {
    const swap = (from: string, to: string) => update(GOOD.map((l) => (l === from ? to : l)));
    expect(fieldOf(() => parseFrontMatter(swap("type: judgement", "type: opinion")))).toBe(
      "updates[0].type",
    );
    expect(fieldOf(() => parseFrontMatter(swap("date: 2026-03-04", "date: 2026-02-30")))).toBe(
      "updates[0].date",
    );
    expect(fieldOf(() => parseFrontMatter(swap("id: restart-claim", "id: Bad Id")))).toBe(
      "updates[0].id",
    );
    expect(
      fieldOf(() => parseFrontMatter(swap(GOOD[7] as string, "links: [javascript:alert(1)]"))),
    ).toBe("updates[0].links");
    expect(
      fieldOf(() => parseFrontMatter(swap(GOOD[7] as string, "links: [http://example.com]"))),
    ).toBe("updates[0].links");
    expect(fieldOf(() => parseFrontMatter(swap(GOOD[7] as string, "links: [//evil.test/x]")))).toBe(
      "updates[0].links",
    );
  });

  test("rejects control characters and off-site resolution in update links", () => {
    const link = (value: string) =>
      update(GOOD.map((l) => (l === GOOD[7] ? `links: [${value}]` : l)));
    for (const bad of ['"/\\t/evil.example/x"', '"/\\n/evil.example"', '"/\\r/evil.example"']) {
      expect(fieldOf(() => parseFrontMatter(link(bad)))).toBe("updates[0].links");
    }
    expect(fieldOf(() => parseFrontMatter(link('"/a\\u0000b"')))).toBe("updates[0].links");
    expect(fieldOf(() => parseFrontMatter(link('"/a\\u007fb"')))).toBe("updates[0].links");
    expect(fieldOf(() => parseFrontMatter(link('"https://exa\\tmple.com/x"')))).toBe(
      "updates[0].links",
    );
    expect(parseFrontMatter(link("/writing/a?b=1#c")).front.updates[0]?.links).toEqual([
      "/writing/a?b=1#c",
    ]);
  });

  test("rejects duplicate update ids", () => {
    const two = withExtra(`updates:\n  - ${GOOD.join("\n    ")}\n  - ${GOOD.join("\n    ")}`);
    expect(fieldOf(() => parseFrontMatter(two))).toBe("updates");
  });
});

describe("reserved slugs", () => {
  const slugged = (slug: string) => DRAFT.replace('slug: "t"', `slug: "${slug}"`);

  test("index and the route words are refused with a slug field error", () => {
    for (const word of ["index", "feed", "page"]) {
      expect(fieldOf(() => parseFrontMatter(slugged(word)))).toBe("slug");
    }
  });

  test("a word that only starts with a route word is fine", () => {
    for (const word of ["index-of-things", "feedback", "pages", "my-page"]) {
      expect(parseFrontMatter(slugged(word)).front.slug).toBe(word);
    }
  });

  test("a previous slug cannot be a route word", () => {
    for (const word of ["index", "feed", "page"]) {
      expect(fieldOf(() => parseFrontMatter(withExtra(`previous_slugs: [${word}]`)))).toBe(
        "previous_slugs",
      );
    }
  });
});
