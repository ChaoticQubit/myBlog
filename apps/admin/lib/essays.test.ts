import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFrontMatter } from "@myblog/content/frontmatter";
import { loadEssays } from "@myblog/content/load";
import {
  appendPin,
  appendShelfSnapshot,
  assembleSource,
  assertInside,
  ConflictError,
  type EditorFields,
  EssayInputError,
  fieldsFromSource,
  isBase,
  isSlug,
  listEssays,
  NO_FILE,
  readBuffer,
  readEssay,
  saveEssay,
  writeBuffer,
} from "./essays.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "myblog-essays-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const PIN = {
  id: "first-pin",
  owner: "someone",
  repo: "repo",
  commit: "a".repeat(40),
  path: "src/main.rs",
  lines: { start: 1, end: 3 },
  label: "The entry point",
  primary: true,
} as const;

function fields(over: Partial<EditorFields> = {}): EditorFields {
  return {
    title: "A draft",
    slug: "a-draft",
    summary: "Short.",
    tags: "one, two",
    status: "draft",
    date: "",
    extra: "",
    body: "Hello.\n",
    ...over,
  };
}

describe("slug and base checks", () => {
  test("a slug is lowercase words joined by hyphens", () => {
    expect(isSlug("a-draft")).toBe(true);
    for (const bad of ["", "../x", "a/b", "A", "a--b", "-a", "a b", "x".repeat(101)]) {
      expect(isSlug(bad)).toBe(false);
    }
  });

  test("a base is a sha256 hex string or the no-file marker", () => {
    expect(isBase("f".repeat(64))).toBe(true);
    expect(isBase(NO_FILE)).toBe(true);
    expect(isBase("abc")).toBe(false);
    expect(isBase(null)).toBe(false);
  });

  test("assertInside trips on an escaping path", () => {
    expect(() => assertInside("/a/b", "/a/b/c.md")).not.toThrow();
    expect(() => assertInside("/a/b", "/a/bc/c.md")).toThrow();
    expect(() => assertInside("/a/b", "/a/c.md")).toThrow();
  });
});

describe("source assembly", () => {
  test("fields round trip through a source and keep the extra front matter", () => {
    const extra = [
      "projects:",
      "  - troupekit",
      "session:",
      "  sources: []",
      "  book: A Book",
      "odd_key: 1",
      "",
    ].join("\n");
    const source = assembleSource(fields({ extra }));
    const back = fieldsFromSource(source);
    expect(back.title).toBe("A draft");
    expect(back.tags).toBe("one, two");
    expect(back.body.trim()).toBe("Hello.");
    expect(back.extra).toContain("odd_key");
    expect(back.extra).toContain("troupekit");
    const parsed = parseFrontMatter(source);
    expect(parsed.front.session.book).toBe("A Book");
    expect(parsed.front.unknownKeys).toContain("odd_key");
  });

  test("extra front matter must be a mapping and cannot override the fields", () => {
    expect(() => assembleSource(fields({ extra: "- a\n- b\n" }))).toThrow(EssayInputError);
    expect(() => assembleSource(fields({ extra: "slug: other\n" }))).toThrow(EssayInputError);
  });

  test("an invalid field is reported by name", () => {
    expect(() => assembleSource(fields({ slug: "Not A Slug" }))).toThrow(/slug/);
    expect(() => assembleSource(fields({ status: "published" }))).toThrow(/date/);
  });

  test("a body that looks like front matter stays the body", () => {
    const source = assembleSource(fields({ body: "---\nnot: yaml\n---\n\ntext\n" }));
    expect(parseFrontMatter(source).body).toContain("not: yaml");
  });
});

describe("saving", () => {
  test("a draft lands in drafts and never in content", () => {
    const saved = saveEssay(root, "drafts", fields(), NO_FILE);
    expect(saved.slug).toBe("a-draft");
    expect(readFileSync(join(root, "drafts", "a-draft.md"), "utf8")).toContain("title: A draft");
    expect(readEssay(root, "content", "a-draft")).toBeUndefined();
    expect(readEssay(root, "drafts", "a-draft")?.hash).toBe(saved.hash);
  });

  test("a draft status cannot be saved into content", () => {
    expect(() => saveEssay(root, "content", fields(), NO_FILE)).toThrow(EssayInputError);
  });

  test("a published essay saves into content/writing", () => {
    saveEssay(root, "content", fields({ status: "published", date: "2026-12-12" }), NO_FILE);
    expect(readFileSync(join(root, "content", "writing", "a-draft.md"), "utf8")).toContain(
      "status: published",
    );
  });

  test("a stale base is refused and the newer edit survives", () => {
    const first = saveEssay(root, "drafts", fields(), NO_FILE);
    const second = saveEssay(root, "drafts", fields({ body: "Newer.\n" }), first.hash);
    expect(second.hash).not.toBe(first.hash);
    expect(() => saveEssay(root, "drafts", fields({ body: "Stale.\n" }), first.hash)).toThrow(
      ConflictError,
    );
    expect(readFileSync(join(root, "drafts", "a-draft.md"), "utf8")).toContain("Newer.");
  });

  test("a new essay cannot replace an existing file", () => {
    saveEssay(root, "drafts", fields(), NO_FILE);
    expect(() => saveEssay(root, "drafts", fields({ body: "Other.\n" }), NO_FILE)).toThrow(
      ConflictError,
    );
  });

  test("a symlinked drafts folder that leaves the root is refused", () => {
    const outside = mkdtempSync(join(tmpdir(), "myblog-outside-"));
    symlinkSync(outside, join(root, "drafts"));
    try {
      expect(() => saveEssay(root, "drafts", fields(), NO_FILE)).toThrow();
      expect(() => readEssay(root, "drafts", "a-draft")).not.toThrow();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("a symlinked essay file is never read or overwritten", () => {
    mkdirSync(join(root, "drafts"));
    const target = join(root, "secret.md");
    writeFileSync(target, "secret");
    symlinkSync(target, join(root, "drafts", "a-draft.md"));
    expect(readEssay(root, "drafts", "a-draft")).toBeUndefined();
    expect(() => saveEssay(root, "drafts", fields(), NO_FILE)).toThrow();
    expect(readFileSync(target, "utf8")).toBe("secret");
  });

  test("the reserved slug new is refused", () => {
    expect(() => saveEssay(root, "drafts", fields({ slug: "new" }), NO_FILE)).toThrow(
      EssayInputError,
    );
  });
});

describe("listing and the public build", () => {
  test("a project root that does not exist yet lists nothing", () => {
    expect(listEssays(join(root, "missing"))).toEqual([]);
    expect(readEssay(join(root, "missing"), "drafts", "a-draft")).toBeUndefined();
  });

  test("lists drafts and published essays and skips the preview buffer", () => {
    saveEssay(root, "drafts", fields(), NO_FILE);
    saveEssay(
      root,
      "content",
      fields({ slug: "out", title: "Out", status: "published", date: "2026-12-12" }),
      NO_FILE,
    );
    writeBuffer(root, "a-draft", { place: "drafts", fields: fields(), base: NO_FILE });
    const rows = listEssays(root);
    expect(rows.map((row) => `${row.place}:${row.slug}`).sort()).toEqual([
      "content:out",
      "drafts:a-draft",
    ]);
  });

  test("a build with a draft present does not emit it", () => {
    saveEssay(root, "drafts", fields(), NO_FILE);
    saveEssay(
      root,
      "content",
      fields({ slug: "out", title: "Out", status: "published", date: "2026-12-12" }),
      NO_FILE,
    );
    writeBuffer(root, "a-draft", { place: "drafts", fields: fields(), base: NO_FILE });
    const set = loadEssays({ root, env: { NODE_ENV: "production" } });
    expect(set.origin).toBe("content");
    expect(set.published.map((essay) => essay.front.slug)).toEqual(["out"]);
  });
});

describe("buffer", () => {
  test("a buffer round trips and refuses a bad key", () => {
    const buffer = { place: "drafts" as const, fields: fields(), base: NO_FILE };
    writeBuffer(root, "new", buffer);
    expect(readBuffer(root, "new")).toEqual(buffer);
    expect(readBuffer(root, "missing")).toBeUndefined();
    expect(() => writeBuffer(root, "../x", buffer)).toThrow();
  });
});

describe("pins", () => {
  test("appends a pin the parser accepts", () => {
    const extra = appendPin("", PIN);
    const source = assembleSource(fields({ extra }));
    const sources = parseFrontMatter(source).front.session.sources;
    expect(sources).toHaveLength(1);
    expect(String(sources[0]?.commit)).toBe("a".repeat(40));
    expect(sources[0]?.lines).toEqual({ start: 1, end: 3 });
  });

  test("keeps earlier sources and refuses a duplicate id", () => {
    const once = appendPin("book: ignored\n", PIN);
    const twice = appendPin(once, { ...PIN, id: "second-pin", primary: false });
    const source = assembleSource(fields({ extra: twice }));
    expect(parseFrontMatter(source).front.session.sources).toHaveLength(2);
    expect(() => appendPin(once, PIN)).toThrow(EssayInputError);
  });
});

describe("shelf snapshot", () => {
  test("stores the shown titles in session where the parser reads them", () => {
    const extra = appendShelfSnapshot("", { book: "One", film: "Two" });
    const session = parseFrontMatter(assembleSource(fields({ extra }))).front.session;
    expect(session.book).toBe("One");
    expect(session.film).toBe("Two");
    expect(session.game).toBeUndefined();
  });

  test("replaces an earlier snapshot, keeps sources, and later input never reaches it", () => {
    const source = { book: "Old", game: "Gone" };
    const pinned = appendPin("", PIN);
    const once = appendShelfSnapshot(pinned, source);
    source.book = "Changed after";
    const twice = appendShelfSnapshot(once, { film: "Now" });
    const session = parseFrontMatter(assembleSource(fields({ extra: twice }))).front.session;
    expect(session.book).toBeUndefined();
    expect(session.game).toBeUndefined();
    expect(session.film).toBe("Now");
    expect(session.sources).toHaveLength(1);
    const first = parseFrontMatter(assembleSource(fields({ extra: once }))).front.session;
    expect(first.book).toBe("Old");
  });

  test("refuses a session that is not a mapping", () => {
    expect(() => appendShelfSnapshot("session: nope\n", { book: "x" })).toThrow(EssayInputError);
  });
});
