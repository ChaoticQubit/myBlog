import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FrontMatterError } from "./frontmatter";
import { ContentError } from "./load";
import {
  assertAllPublished,
  loadUnfinished,
  parseUnfinished,
  UNFINISHED_STATUSES,
} from "./unfinished";

let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "unfinished-"));
  mkdirSync(join(root, "content", "unfinished"), { recursive: true });
  mkdirSync(join(root, "fixtures", "unfinished"), { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function entry(slug: string, extra = "", options: { published?: string; touched?: string } = {}) {
  const published = options.published ?? "true";
  const touched = options.touched ?? "2026-01-01";
  return `---\ntitle: "T ${slug}"\nslug: ${slug}\nquestion: "Q ${slug}?"\nstatus: paused\nlast_touched: ${touched}\npublished: ${published}\n${extra}---\n\nbody of ${slug}\n`;
}

function put(dir: string, name: string, text: string): void {
  writeFileSync(join(root, dir, name), text);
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

function problems(run: () => unknown): readonly string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof ContentError) return error.problems;
    throw error;
  }
  throw new Error("expected a ContentError");
}

describe("parseUnfinished", () => {
  test("reads every field", () => {
    const text = entry(
      "sample-a",
      'project: troupekit\nnext_experiment: "Try a second worker"\nevidence:\n  - https://example.com/a\n  - /writing/x\n',
    );
    const { front, body } = parseUnfinished(text);
    expect(front.title).toBe("T sample-a");
    expect(front.question).toBe("Q sample-a?");
    expect(front.status).toBe("paused");
    expect(front.lastTouched).toBe("2026-01-01T00:00:00.000Z");
    expect(front.published).toBe(true);
    expect(front.project).toBe("troupekit");
    expect(front.nextExperiment).toBe("Try a second worker");
    expect(front.evidence).toEqual(["https://example.com/a", "/writing/x"]);
    expect(body.trim()).toBe("body of sample-a");
  });

  test("accepts every status and no other", () => {
    for (const status of UNFINISHED_STATUSES) {
      const text = entry("a").replace("status: paused", `status: ${status}`);
      expect(parseUnfinished(text).front.status).toBe(status);
    }
    expect(fieldOf(() => parseUnfinished(entry("a").replace("paused", "dormant")))).toBe("status");
  });

  test("an entry is hidden unless published is exactly true", () => {
    expect(parseUnfinished(entry("a").replace("published: true\n", "")).front.published).toBe(
      false,
    );
    expect(fieldOf(() => parseUnfinished(entry("a", "", { published: "yes" })))).toBe("published");
  });

  test("names the field of every invalid value", () => {
    expect(fieldOf(() => parseUnfinished(entry("a").replace(/question:.*\n/, "")))).toBe(
      "question",
    );
    expect(fieldOf(() => parseUnfinished(entry("a").replace(/last_touched:.*\n/, "")))).toBe(
      "last_touched",
    );
    expect(fieldOf(() => parseUnfinished(entry("a", "", { touched: "2026-02-30" })))).toBe(
      "last_touched",
    );
    expect(fieldOf(() => parseUnfinished(entry("a", "project: Not A Slug\n")))).toBe("project");
    expect(fieldOf(() => parseUnfinished(entry("a", "evidence:\n  - http://example.com\n")))).toBe(
      "evidence",
    );
    expect(fieldOf(() => parseUnfinished(entry("A_b")))).toBe("slug");
    expect(fieldOf(() => parseUnfinished("no front matter"))).toBe("block");
  });

  test("lists unknown keys", () => {
    expect(parseUnfinished(entry("a", "mood: low\n")).front.unknownKeys).toEqual(["mood"]);
  });
});

describe("loadUnfinished", () => {
  test("returns only published entries, newest first", () => {
    put("content/unfinished", "old.md", entry("old", "", { touched: "2025-01-01" }));
    put("content/unfinished", "new.md", entry("new", "", { touched: "2026-06-01" }));
    put("content/unfinished", "secret.md", entry("secret", "", { published: "false" }));
    const set = loadUnfinished({ root, env: {} });
    expect(set.published.map((item) => item.front.slug)).toEqual(["new", "old"]);
    expect(set.origin).toBe("content");
    expect(JSON.stringify(set)).not.toContain("secret");
  });

  test("a withdrawn entry disappears once published is false", () => {
    put("content/unfinished", "a.md", entry("a"));
    put("content/unfinished", "b.md", entry("b"));
    expect(loadUnfinished({ root, env: {} }).published).toHaveLength(2);
    put("content/unfinished", "b.md", entry("b", "", { published: "false" }));
    expect(loadUnfinished({ root, env: {} }).published.map((item) => item.front.slug)).toEqual([
      "a",
    ]);
  });

  test("ignores dotfiles and non-Markdown files", () => {
    put("content/unfinished", "a.md", entry("a"));
    put("content/unfinished", ".hidden.md", entry("hidden"));
    put("content/unfinished", "notes.txt", entry("notes"));
    expect(loadUnfinished({ root, env: {} }).published.map((item) => item.front.slug)).toEqual([
      "a",
    ]);
  });

  test("reports every invalid file in one ContentError", () => {
    put("content/unfinished", "a.md", entry("a").replace(/question:.*\n/, ""));
    put("content/unfinished", "b.md", entry("other"));
    put("content/unfinished", "c.md", "plain");
    const found = problems(() => loadUnfinished({ root, env: {} }));
    expect(found).toHaveLength(3);
    expect(found[0]).toContain("content/unfinished/a.md");
    expect(found[0]).toContain("question");
    expect(found[1]).toContain("must equal the file name");
  });

  test("refuses two files that share a slug", () => {
    put("content/unfinished", "a.md", entry("a"));
    put("content/unfinished", "a.markdown", entry("a"));
    const found = problems(() => loadUnfinished({ root, env: {} }));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("slug a is already used by");
  });

  test("a hidden entry that is invalid still fails the load", () => {
    put(
      "content/unfinished",
      "a.md",
      entry("a", "", { published: "false" }).replace("paused", "x"),
    );
    expect(problems(() => loadUnfinished({ root, env: {} }))).toHaveLength(1);
  });

  test("refuses content/unfinished when it is a symbolic link", () => {
    rmSync(join(root, "content", "unfinished"), { recursive: true });
    mkdirSync(join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), join(root, "content", "unfinished"));
    expect(problems(() => loadUnfinished({ root, env: {} }))).toEqual([
      "content/unfinished: must not be or sit below a symbolic link",
    ]);
  });

  test("falls back to fixtures when content is empty", () => {
    put("fixtures/unfinished", "sample-a.md", entry("sample-a"));
    const set = loadUnfinished({ root, env: {} });
    expect(set.origin).toBe("fixtures");
    expect(set.published).toHaveLength(1);
  });

  test("a production build with no entries is empty and never reads fixtures", () => {
    put("fixtures/unfinished", "sample-a.md", entry("sample-a"));
    const set = loadUnfinished({ root, env: { VERCEL_ENV: "production" } });
    expect(set.origin).toBe("content");
    expect(set.published).toEqual([]);
  });

  test("MYBLOG_CONTENT=fixtures forces fixtures and production refuses it", () => {
    put("content/unfinished", "real.md", entry("real"));
    put("fixtures/unfinished", "sample-a.md", entry("sample-a"));
    const set = loadUnfinished({ root, env: { MYBLOG_CONTENT: "fixtures" } });
    expect(set.published.map((item) => item.front.slug)).toEqual(["sample-a"]);
    expect(() =>
      loadUnfinished({ root, env: { MYBLOG_CONTENT: "fixtures", VERCEL_ENV: "production" } }),
    ).toThrow("fixtures/ must not be imported");
    expect(() => loadUnfinished({ root, env: { MYBLOG_CONTENT: "other" } })).toThrow(
      'MYBLOG_CONTENT must be "fixtures" or unset',
    );
  });

  test("warns about unknown keys", () => {
    put("content/unfinished", "a.md", entry("a", "mood: low\n"));
    expect(loadUnfinished({ root, env: {} }).warnings).toEqual([
      "content/unfinished/a.md: unknown key mood",
    ]);
  });
});

describe("assertAllPublished", () => {
  test("trips on an entry that is not published", () => {
    const hidden = parseUnfinished(entry("a", "", { published: "false" }));
    expect(() => assertAllPublished([{ ...hidden, file: "a.md" }])).toThrow();
  });
});
