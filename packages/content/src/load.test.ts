import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentError, loadEssays } from "./load";

let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "content-"));
  mkdirSync(join(root, "content", "writing"), { recursive: true });
  mkdirSync(join(root, "fixtures", "essays"), { recursive: true });
  mkdirSync(join(root, "drafts"), { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function essay(slug: string, extra = "", options: { status?: string; date?: string } = {}): string {
  const status = options.status ?? "published";
  const date = options.date ?? "2026-01-01";
  return `---\ntitle: "${slug}"\nslug: ${slug}\nsummary: "S"\nstatus: ${status}\ndate: ${date}\n${extra}---\n\nbody of ${slug}\n`;
}

function put(dir: string, name: string, text: string | Uint8Array): void {
  writeFileSync(join(root, dir, name), text);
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

const PROD = { VERCEL_ENV: "production" };

describe("loadEssays", () => {
  test("returns published essays newest first", () => {
    put("content/writing", "old.md", essay("old", "", { date: "2025-01-01" }));
    put("content/writing", "new.md", essay("new", "", { date: "2026-06-01" }));
    put("content/writing", "mid.markdown", essay("mid", "", { date: "2026-01-01T00:00:00-05:00" }));
    const set = loadEssays({ root, env: PROD });
    expect(set.published.map((e) => e.front.slug)).toEqual(["new", "mid", "old"]);
    expect(set.origin).toBe("content");
    expect(set.published[0]?.file).toBe("content/writing/new.md");
  });

  test("excludes drafts from every public result", () => {
    put("content/writing", "pub.md", essay("pub"));
    put(
      "content/writing",
      "wip.md",
      essay("wip", "previous_slugs: [wip-old]\n", { status: "draft" }),
    );
    const set = loadEssays({ root, env: PROD });
    expect(set.published.map((e) => e.front.slug)).toEqual(["pub"]);
    expect(set.withdrawn).toEqual([]);
    expect(set.redirects.size).toBe(0);
  });

  test("never reads drafts/", () => {
    put("content/writing", "pub.md", essay("pub"));
    put("drafts", "secret.md", essay("secret"));
    put("drafts", "broken.md", "not even front matter");
    const set = loadEssays({ root, env: PROD });
    expect(set.published.map((e) => e.front.slug)).toEqual(["pub"]);
  });

  test("lists withdrawn slugs, with their old slugs, for a 410", () => {
    put(
      "content/writing",
      "gone.md",
      essay("gone", "previous_slugs: [gone-old]\n", { status: "withdrawn" }),
    );
    put("content/writing", "pub.md", essay("pub"));
    const set = loadEssays({ root, env: PROD });
    expect(set.withdrawn).toEqual(["gone", "gone-old"]);
    expect(set.published.map((e) => e.front.slug)).toEqual(["pub"]);
  });

  test("maps previous slugs of published essays to the live slug", () => {
    put("content/writing", "pub.md", essay("pub", "previous_slugs: [older, oldest]\n"));
    const { redirects } = loadEssays({ root, env: PROD });
    expect(redirects).toBeInstanceOf(Map);
    expect([...redirects]).toEqual([
      ["older", "pub"],
      ["oldest", "pub"],
    ]);
    expect(redirects.get("constructor")).toBeUndefined();
    expect(redirects.get("__proto__")).toBeUndefined();
  });

  test("ignores other extensions, dotfiles, folders and symlinks", () => {
    put("content/writing", "pub.md", essay("pub"));
    put("content/writing", "notes.txt", "x");
    put("content/writing", ".hidden.md", "x");
    mkdirSync(join(root, "content", "writing", "sub.md"));
    symlinkSync(join(root, "drafts"), join(root, "content", "writing", "link.md"));
    expect(loadEssays({ root, env: PROD }).published).toHaveLength(1);
  });

  test("reports unknown keys as warnings", () => {
    put("content/writing", "pub.md", essay("pub", "mood: odd\n"));
    expect(loadEssays({ root, env: PROD }).warnings).toEqual([
      "content/writing/pub.md: unknown key mood",
    ]);
  });
});

describe("loadEssays failures", () => {
  test("names the file and field of invalid front matter, and lists every file", () => {
    put("content/writing", "a.md", essay("a", "", { date: "2026-02-30" }));
    put("content/writing", "b.md", essay("b").replace("summary", "sumary"));
    const found = problems(() => loadEssays({ root, env: PROD }));
    expect(found).toHaveLength(2);
    expect(found[0]).toContain("content/writing/a.md: front matter date");
    expect(found[1]).toContain("content/writing/b.md: front matter summary");
  });

  test("rejects a slug that differs from the file name", () => {
    put("content/writing", "a.md", essay("b"));
    expect(problems(() => loadEssays({ root, env: PROD }))[0]).toContain(
      "must equal the file name",
    );
  });

  test("rejects duplicate slugs from .md and .markdown", () => {
    put("content/writing", "a.md", essay("a"));
    put("content/writing", "a.markdown", essay("a"));
    expect(problems(() => loadEssays({ root, env: PROD })).join("\n")).toContain("already used");
  });

  test("rejects a previous slug that is a live slug, even of a draft", () => {
    put("content/writing", "a.md", essay("a", "previous_slugs: [b]\n"));
    put("content/writing", "b.md", essay("b", "", { status: "draft" }));
    expect(problems(() => loadEssays({ root, env: PROD })).join("\n")).toContain("collides");
  });

  test("rejects a previous slug claimed by two essays", () => {
    put("content/writing", "a.md", essay("a", "previous_slugs: [x]\n"));
    put("content/writing", "b.md", essay("b", "previous_slugs: [x]\n"));
    expect(problems(() => loadEssays({ root, env: PROD })).join("\n")).toContain("also claimed");
  });

  test("rejects a file that is not UTF-8", () => {
    put("content/writing", "a.md", new Uint8Array([0x2d, 0x2d, 0x2d, 0xff, 0xfe]));
    expect(problems(() => loadEssays({ root, env: PROD }))[0]).toContain("not valid UTF-8");
  });

  test("a content folder with a broken file never falls back to fixtures", () => {
    put("content/writing", "a.md", "broken");
    put("fixtures/essays", "f.md", essay("f"));
    expect(problems(() => loadEssays({ root, env: {} })).length).toBe(1);
  });
});

describe("fixture fallback", () => {
  test("outside production an empty content folder falls back to fixtures", () => {
    put("fixtures/essays", "f.md", essay("f"));
    const set = loadEssays({ root, env: { VERCEL_ENV: "preview" } });
    expect(set.origin).toBe("fixtures");
    expect(set.published.map((e) => e.front.slug)).toEqual(["f"]);
  });

  test("a missing content folder also falls back", () => {
    rmSync(join(root, "content"), { recursive: true });
    put("fixtures/essays", "f.md", essay("f"));
    expect(loadEssays({ root, env: {} }).origin).toBe("fixtures");
  });

  test("production with an empty content folder is empty and never reads fixtures", () => {
    put("fixtures/essays", "f.md", essay("f"));
    const set = loadEssays({ root, env: PROD });
    expect(set.origin).toBe("content");
    expect(set.published).toEqual([]);
  });

  test("content wins over fixtures, and fixture drafts stay hidden", () => {
    put("content/writing", "real.md", essay("real"));
    put("fixtures/essays", "f.md", essay("f"));
    const set = loadEssays({ root, env: {} });
    expect(set.origin).toBe("content");
    expect(set.published.map((e) => e.front.slug)).toEqual(["real"]);
    rmSync(join(root, "content", "writing", "real.md"));
    put("fixtures/essays", "f.md", essay("f", "", { status: "draft" }));
    expect(loadEssays({ root, env: {} }).published).toEqual([]);
  });
});

describe("an explicit fixture source", () => {
  const FIXTURES = { MYBLOG_CONTENT: "fixtures" };

  test("loads fixtures even when content has real essays", () => {
    put("content/writing", "real.md", essay("real"));
    put("fixtures/essays", "f.md", essay("f"));
    const set = loadEssays({ root, env: FIXTURES });
    expect(set.origin).toBe("fixtures");
    expect(set.published.map((e) => e.front.slug)).toEqual(["f"]);
  });

  test("is refused in a production build, even with real content", () => {
    put("content/writing", "real.md", essay("real"));
    put("fixtures/essays", "f.md", essay("f"));
    const env = { ...FIXTURES, VERCEL_ENV: "production" };
    expect(() => loadEssays({ root, env })).toThrow("fixtures/ must not be imported");
  });

  test("an unknown source value is a hard error", () => {
    expect(() => loadEssays({ root, env: { MYBLOG_CONTENT: "other" } })).toThrow("MYBLOG_CONTENT");
  });
});

describe("the fixture folder", () => {
  test("the sample draft is never published", () => {
    const repo = join(import.meta.dir, "../../..");
    for (const name of ["where-does-an-agent-wake-up.md", "a-sample-draft-never-published.md"]) {
      put("fixtures/essays", name, readFileSync(join(repo, "fixtures", "essays", name)));
    }
    const set = loadEssays({ root, env: {} });
    expect(set.origin).toBe("fixtures");
    expect(set.published.map((e) => e.front.slug)).toEqual(["where-does-an-agent-wake-up"]);
  });
});

describe("a symlinked content folder", () => {
  test("content/writing as a symlink is refused", () => {
    rmSync(join(root, "content", "writing"), { recursive: true });
    symlinkSync(join(root, "drafts"), join(root, "content", "writing"));
    put("drafts", "secret.md", essay("secret"));
    const found = problems(() => loadEssays({ root, env: PROD }));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("content/writing");
    expect(found[0]).toContain("symbolic link");
  });

  test("content as a symlink is refused", () => {
    rmSync(join(root, "content"), { recursive: true });
    mkdirSync(join(root, "drafts", "writing"));
    symlinkSync(join(root, "drafts"), join(root, "content"));
    expect(problems(() => loadEssays({ root, env: PROD }))[0]).toContain("symbolic link");
  });

  test("a root that is itself reached through a symlink still loads", () => {
    put("content/writing", "a.md", essay("a"));
    const alias = `${root}-alias`;
    symlinkSync(root, alias);
    try {
      expect(loadEssays({ root: alias, env: PROD }).published).toHaveLength(1);
    } finally {
      rmSync(alias);
    }
  });
});

describe("reserved slugs", () => {
  test("an essay named index is refused", () => {
    put("content/writing", "index.md", essay("index"));
    expect(problems(() => loadEssays({ root, env: PROD }))[0]).toContain("slug");
  });
});
