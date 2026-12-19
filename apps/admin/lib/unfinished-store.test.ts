import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEntry,
  listEntries,
  readEntry,
  saveEntry,
  setPublished,
  slugFromTitle,
} from "./unfinished-store.ts";

let root = "";
let dir = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "unfinished-admin-"));
  dir = join(root, "content", "unfinished");
  mkdirSync(dir, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function source(slug: string, published = true, extra = ""): string {
  return `---\ntitle: "T"\nslug: ${slug}\nquestion: "Q?"\nstatus: paused\nlast_touched: 2026-01-01\npublished: ${published}\n${extra}---\n\nbody\n`;
}

function put(name: string, text: string): void {
  writeFileSync(join(dir, name), text);
}

function trips(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.constructor.name : "other";
  }
  return "none";
}

describe("listEntries", () => {
  test("lists hidden and published entries with their state", () => {
    put("a.md", source("a"));
    put("b.md", source("b", false));
    const found = listEntries(root);
    expect(found.map((entry) => [entry.slug, entry.published])).toEqual([
      ["a", true],
      ["b", false],
    ]);
    expect(found[0]?.version).toMatch(/^\d+:[0-9a-f]{64}$/);
  });

  test("shows an invalid entry with its error and counts it unpublished", () => {
    put("a.md", "no front matter");
    const [entry] = listEntries(root);
    expect(entry?.published).toBe(false);
    expect(entry?.error).toContain("block");
  });

  test("returns nothing when the folder is missing", () => {
    rmSync(dir, { recursive: true });
    expect(listEntries(root)).toEqual([]);
  });

  test("refuses a symbolic link folder", () => {
    rmSync(dir, { recursive: true });
    mkdirSync(join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), dir);
    expect(trips(() => listEntries(root))).toBe("StoreError");
  });
});

describe("saveEntry", () => {
  test("rewrites the entry when the version matches", () => {
    put("a.md", source("a"));
    const entry = readEntry(root, "a");
    saveEntry(root, "a", source("a", true, 'next_experiment: "Again"\n'), entry?.version ?? "");
    expect(readFileSync(join(dir, "a.md"), "utf8")).toContain("next_experiment");
    expect(readdirSync(dir)).toEqual(["a.md"]);
  });

  test("refuses a stale version with a conflict and keeps the file", () => {
    put("a.md", source("a"));
    const entry = readEntry(root, "a");
    put("a.md", source("a", true, 'next_experiment: "Other"\n'));
    const before = readFileSync(join(dir, "a.md"), "utf8");
    expect(trips(() => saveEntry(root, "a", source("a"), entry?.version ?? ""))).toBe(
      "ConflictError",
    );
    expect(readFileSync(join(dir, "a.md"), "utf8")).toBe(before);
  });

  test("a changed mtime alone is a conflict", () => {
    put("a.md", source("a"));
    const entry = readEntry(root, "a");
    const [, hash] = (entry?.version ?? "").split(":");
    expect(trips(() => saveEntry(root, "a", source("a"), `1:${hash}`))).toBe("ConflictError");
  });

  test("refuses text that does not validate, or names another slug", () => {
    put("a.md", source("a"));
    const version = readEntry(root, "a")?.version ?? "";
    expect(trips(() => saveEntry(root, "a", "plain", version))).toBe("StoreError");
    expect(trips(() => saveEntry(root, "a", source("b"), version))).toBe("StoreError");
    expect(readFileSync(join(dir, "a.md"), "utf8")).toBe(source("a"));
  });

  test("never creates a file for an unknown slug", () => {
    expect(trips(() => saveEntry(root, "ghost", source("ghost"), "0:x"))).toBe("StoreError");
    expect(readdirSync(dir)).toEqual([]);
  });

  test("refuses a slug that could leave the folder", () => {
    for (const slug of ["../x", "a/b", "..", "A", "a.md", "", "a".repeat(81)]) {
      expect(trips(() => readEntry(root, slug))).toBe("StoreError");
    }
  });

  test("refuses an entry that is a symbolic link", () => {
    writeFileSync(join(root, "outside.md"), source("a"));
    symlinkSync(join(root, "outside.md"), join(dir, "a.md"));
    expect(trips(() => saveEntry(root, "a", source("a"), "0:x"))).toBe("StoreError");
    expect(readFileSync(join(root, "outside.md"), "utf8")).toBe(source("a"));
  });
});

describe("setPublished", () => {
  test("withdraws and republishes by changing only the published line", () => {
    put("a.md", source("a"));
    const first = readEntry(root, "a");
    setPublished(root, "a", false, first?.version ?? "");
    expect(readFileSync(join(dir, "a.md"), "utf8")).toBe(source("a", false));
    const second = readEntry(root, "a");
    setPublished(root, "a", true, second?.version ?? "");
    expect(readFileSync(join(dir, "a.md"), "utf8")).toBe(source("a", true));
  });

  test("adds the line when the entry never had one", () => {
    put("a.md", source("a").replace("published: true\n", ""));
    setPublished(root, "a", true, readEntry(root, "a")?.version ?? "");
    expect(readEntry(root, "a")?.published).toBe(true);
  });

  test("refuses a stale version", () => {
    put("a.md", source("a"));
    expect(trips(() => setPublished(root, "a", false, "0:x"))).toBe("ConflictError");
  });

  test("never touches a published line in the body", () => {
    const body = "published: true\n";
    put("a.md", source("a").replace("body\n", body));
    setPublished(root, "a", false, readEntry(root, "a")?.version ?? "");
    const after = readFileSync(join(dir, "a.md"), "utf8");
    expect(after).toBe(source("a", false).replace("body\n", body));
  });

  test("adds the key in the front matter when absent, leaving a body line alone", () => {
    const text = source("a")
      .replace("published: true\n", "")
      .replace("body\n", "published: true\n");
    put("a.md", text);
    setPublished(root, "a", false, readEntry(root, "a")?.version ?? "");
    const after = readFileSync(join(dir, "a.md"), "utf8");
    expect(readEntry(root, "a")?.published).toBe(false);
    expect(after.endsWith("---\n\npublished: true\n")).toBe(true);
  });

  test("handles a quoted key and spacing before the colon", () => {
    for (const key of ['"published":', "'published':", "published :"]) {
      put("a.md", source("a").replace("published:", key));
      setPublished(root, "a", false, readEntry(root, "a")?.version ?? "");
      const entry = readEntry(root, "a");
      expect(entry?.error).toBeUndefined();
      expect(entry?.published).toBe(false);
      expect(readFileSync(join(dir, "a.md"), "utf8").match(/published/g)).toHaveLength(1);
    }
  });

  test("refuses and writes nothing when the result does not parse to the request", () => {
    const text = source("a").replace("published: true", "published: >\n  yes");
    put("a.md", text);
    const version = readEntry(root, "a")?.version ?? "";
    expect(trips(() => setPublished(root, "a", true, version))).toBe("StoreError");
    expect(readFileSync(join(dir, "a.md"), "utf8")).toBe(text);
  });

  test("refuses when the shown text differs from the file", () => {
    put("a.md", source("a"));
    const version = readEntry(root, "a")?.version ?? "";
    const shown = source("a").replace("body", "edited");
    expect(trips(() => setPublished(root, "a", false, version, shown))).toBe("UnsavedEditsError");
    expect(readFileSync(join(dir, "a.md"), "utf8")).toBe(source("a"));
  });

  test("accepts shown text that differs only in line endings", () => {
    put("a.md", source("a"));
    const version = readEntry(root, "a")?.version ?? "";
    setPublished(root, "a", false, version, source("a").replace(/\n/g, "\r\n"));
    expect(readEntry(root, "a")?.published).toBe(false);
  });
});

const DAY = new Date("2026-03-04T10:00:00Z");

describe("slugFromTitle", () => {
  test("derives the site slug from a title", () => {
    expect(slugFromTitle("  Hello, World!  ")).toBe("hello-world");
  });

  test("refuses titles with no usable letters or digits", () => {
    expect(trips(() => slugFromTitle("!!!"))).toBe("StoreError");
    expect(trips(() => slugFromTitle("   "))).toBe("StoreError");
  });

  test("refuses titles that do not reduce to a plain slug", () => {
    expect(trips(() => slugFromTitle("../etc/passwd"))).toBe("none");
    expect(slugFromTitle("../etc/passwd")).toBe("etc-passwd");
    expect(trips(() => slugFromTitle("/abs/path"))).toBe("none");
    expect(slugFromTitle("/abs/path")).toBe("abs-path");
    expect(trips(() => slugFromTitle("\u00e9t\u00e9 \u65e5\u672c\u8a9e"))).toBe("StoreError");
    expect(trips(() => slugFromTitle("a".repeat(200)))).toBe("StoreError");
  });
});

describe("createEntry", () => {
  const input = { title: "Sample New Idea", question: "Sample: why?", body: "Sample body." };

  test("writes a hidden entry the loader accepts", () => {
    const slug = createEntry(root, input, DAY);
    expect(slug).toBe("sample-new-idea");
    const view = readEntry(root, slug);
    expect(view.error).toBeUndefined();
    expect(view.published).toBe(false);
    expect(view.raw).toContain("last_touched: 2026-03-04");
    expect(view.raw).toContain("Sample body.");
    expect(readdirSync(dir)).toEqual(["sample-new-idea.md"]);
  });

  test("creates content/unfinished when it does not exist yet", () => {
    rmSync(dir, { recursive: true });
    createEntry(root, input, DAY);
    expect(readdirSync(dir)).toEqual(["sample-new-idea.md"]);
  });

  test("refuses an existing slug and never overwrites", () => {
    put("sample-new-idea.md", source("sample-new-idea"));
    const before = readFileSync(join(dir, "sample-new-idea.md"), "utf8");
    expect(trips(() => createEntry(root, input, DAY))).toBe("ExistsError");
    expect(readFileSync(join(dir, "sample-new-idea.md"), "utf8")).toBe(before);
  });

  test("refuses a slug held by a .markdown file too", () => {
    put("sample-new-idea.markdown", source("sample-new-idea"));
    expect(trips(() => createEntry(root, input, DAY))).toBe("ExistsError");
  });

  test("a second identical create is refused", () => {
    createEntry(root, input, DAY);
    expect(trips(() => createEntry(root, input, DAY))).toBe("ExistsError");
  });

  test("requires title and question", () => {
    expect(trips(() => createEntry(root, { ...input, title: "" }, DAY))).toBe("StoreError");
    expect(trips(() => createEntry(root, { ...input, question: " " }, DAY))).toBe("StoreError");
    expect(readdirSync(dir)).toEqual([]);
  });

  test("refuses multi-line or oversize title and question", () => {
    expect(trips(() => createEntry(root, { ...input, title: "A\nB" }, DAY))).toBe("StoreError");
    expect(trips(() => createEntry(root, { ...input, question: "A\nB" }, DAY))).toBe("StoreError");
    expect(trips(() => createEntry(root, { ...input, question: "q".repeat(501) }, DAY))).toBe(
      "StoreError",
    );
  });

  test("refuses an unknown status and an oversize body", () => {
    expect(trips(() => createEntry(root, { ...input, status: "done" }, DAY))).toBe("StoreError");
    expect(trips(() => createEntry(root, { ...input, body: "x".repeat(200_001) }, DAY))).toBe(
      "StoreError",
    );
    expect(readdirSync(dir)).toEqual([]);
  });

  test("quotes and backslashes in the title survive a round trip", () => {
    const slug = createEntry(root, { ...input, title: 'Say "hi" \\ there' }, DAY);
    expect(readEntry(root, slug).title).toBe('Say "hi" \\ there');
  });

  test("keeps every write inside content/unfinished and leaves no staging file", () => {
    createEntry(root, input, DAY);
    expect(readdirSync(join(root, "content"))).toEqual(["unfinished"]);
    expect(readdirSync(root)).toEqual(["content"]);
  });

  test("refuses a symbolic-linked content/unfinished", () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "elsewhere-"));
    rmSync(dir, { recursive: true });
    symlinkSync(elsewhere, dir);
    expect(trips(() => createEntry(root, input, DAY))).toBe("StoreError");
    expect(readdirSync(elsewhere)).toEqual([]);
    rmSync(elsewhere, { recursive: true, force: true });
  });
});
