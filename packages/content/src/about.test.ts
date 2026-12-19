import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProfile } from "./about";
import { ContentError } from "./load";

let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "about-"));
  mkdirSync(join(root, "content"), { recursive: true });
  mkdirSync(join(root, "fixtures"), { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const PROD = { VERCEL_ENV: "production" };

function profile(front: string, body = "Body text.\n"): string {
  return `---\n${front}---\n\n${body}`;
}

function put(dir: "content" | "fixtures", text: string | Uint8Array): void {
  writeFileSync(join(root, dir, "about.md"), text);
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

describe("loadProfile source", () => {
  test("a missing content/about.md is an empty profile, never the fixture", () => {
    put("fixtures", profile('name: "Sample Person"\n'));
    const result = loadProfile({ root, env: {} });
    expect(result).toEqual({
      handles: [],
      body: "",
      unknownKeys: [],
      origin: "content",
    });
  });

  test("a missing content/about.md is empty in a production build too", () => {
    expect(loadProfile({ root, env: PROD }).name).toBeUndefined();
  });

  test("reads every field the owner supplied", () => {
    put(
      "content",
      profile(
        [
          'name: "Pat Example"',
          'short_bio: "Short."',
          'long_bio: "First paragraph.\\n\\nSecond paragraph."',
          "handles:",
          '  - label: "Code"',
          '    url: "https://example.invalid/pat"',
          "",
        ].join("\n"),
        "## Heading\n\nMore.\n",
      ),
    );
    const result = loadProfile({ root, env: PROD });
    expect(result.name).toBe("Pat Example");
    expect(result.shortBio).toBe("Short.");
    expect(result.longBio).toBe("First paragraph.\n\nSecond paragraph.");
    expect(result.handles).toEqual([{ label: "Code", url: "https://example.invalid/pat" }]);
    expect(result.body).toBe("## Heading\n\nMore.\n");
    expect(result.origin).toBe("content");
  });

  test("only a name is enough, and absent fields stay absent", () => {
    put("content", profile('name: "Pat"\n', ""));
    const result = loadProfile({ root, env: {} });
    expect(result.name).toBe("Pat");
    expect("shortBio" in result).toBe(false);
    expect("longBio" in result).toBe(false);
    expect(result.handles).toEqual([]);
    expect(result.body).toBe("");
  });

  test("MYBLOG_CONTENT=fixtures reads fixtures/about.md whatever content holds", () => {
    put("content", profile('name: "Real"\n'));
    put("fixtures", profile('name: "Sample Person"\n'));
    const result = loadProfile({ root, env: { MYBLOG_CONTENT: "fixtures" } });
    expect(result.name).toBe("Sample Person");
    expect(result.origin).toBe("fixtures");
  });

  test("MYBLOG_CONTENT=fixtures is refused in a production build", () => {
    put("fixtures", profile('name: "Sample Person"\n'));
    expect(() => loadProfile({ root, env: { ...PROD, MYBLOG_CONTENT: "fixtures" } })).toThrow(
      "fixtures/ must not be imported",
    );
  });

  test("any other MYBLOG_CONTENT value is refused", () => {
    expect(() => loadProfile({ root, env: { MYBLOG_CONTENT: "content" } })).toThrow(
      'MYBLOG_CONTENT must be "fixtures" or unset',
    );
  });

  test("forced fixtures with no fixture file is an empty profile", () => {
    const result = loadProfile({ root, env: { MYBLOG_CONTENT: "fixtures" } });
    expect(result.name).toBeUndefined();
    expect(result.origin).toBe("fixtures");
  });

  test("the committed fixture is obviously synthetic", () => {
    const repo = join(import.meta.dir, "..", "..", "..");
    const result = loadProfile({ root: repo, env: { MYBLOG_CONTENT: "fixtures" } });
    expect(result.name).toBe("Sample Person");
    expect(result.handles.length).toBeGreaterThan(0);
    for (const handle of result.handles) expect(handle.url).toContain(".invalid");
  });
});

describe("loadProfile field errors", () => {
  test("a missing block names the file", () => {
    put("content", "no front matter\n");
    expect(problems(() => loadProfile({ root, env: {} }))).toEqual([
      "content/about.md: front matter block is missing",
    ]);
  });

  test("invalid YAML is a block error", () => {
    put("content", "---\nname: [unclosed\n---\n");
    expect(problems(() => loadProfile({ root, env: {} }))[0]).toContain("is not valid YAML");
  });

  test("a front matter block that is not a mapping is refused", () => {
    put("content", "---\n- a\n- b\n---\n");
    expect(problems(() => loadProfile({ root, env: {} }))[0]).toContain("must be a YAML mapping");
  });

  test("an oversized block is refused", () => {
    put("content", `---\nname: "${"a".repeat(21_000)}"\n---\n`);
    expect(problems(() => loadProfile({ root, env: {} }))[0]).toContain("exceeds");
  });

  test("name is required", () => {
    put("content", profile('short_bio: "x"\n'));
    expect(problems(() => loadProfile({ root, env: {} }))).toEqual([
      "content/about.md: front matter name must be a non-empty string",
    ]);
  });

  test("blank, over-long and non-string fields are refused", () => {
    const cases: [string, string][] = [
      ['name: "   "\n', "name"],
      [`name: "${"a".repeat(101)}"\n`, "name"],
      ["name: 5\n", "name"],
      ['name: "A"\nshort_bio: ""\n', "short_bio"],
      [`name: "A"\nshort_bio: "${"a".repeat(301)}"\n`, "short_bio"],
      [`name: "A"\nlong_bio: "${"a".repeat(4001)}"\n`, "long_bio"],
      ['name: "A\\uD800"\n', "name"],
    ];
    for (const [front, field] of cases) {
      put("content", profile(front));
      expect(problems(() => loadProfile({ root, env: {} }))[0]).toContain(`front matter ${field} `);
    }
  });

  test("handles must be a list of labelled https URLs", () => {
    const cases: [string, string][] = [
      ["handles: x\n", "must be a list"],
      ["handles:\n  - x\n", "handles[0] must be a mapping"],
      ['handles:\n  - url: "https://a.invalid"\n', "handles[0].label"],
      ['handles:\n  - label: "A"\n', "handles[0].url"],
      ['handles:\n  - label: "A"\n    url: "http://a.invalid"\n', "https URL"],
      ['handles:\n  - label: "A"\n    url: "mailto:a@a.invalid"\n', "https URL"],
      ['handles:\n  - label: "A"\n    url: "https://u:p@a.invalid"\n', "without credentials"],
      ['handles:\n  - label: "A"\n    url: "not a url"\n', "https URL"],
      ['handles:\n  - label: "A"\n    url: "https://a.invalid/\\u0007"\n', "control"],
      [
        `handles:\n  - label: "A"\n    url: "https://a.invalid/${"a".repeat(500)}"\n`,
        "at most 500",
      ],
    ];
    for (const [handles, reason] of cases) {
      put("content", profile(`name: "A"\n${handles}`));
      expect(problems(() => loadProfile({ root, env: {} }))[0]).toContain(reason);
    }
  });

  test("more than ten handles are refused", () => {
    const many = Array.from(
      { length: 11 },
      (_, index) => `  - label: "L${index}"\n    url: "https://a.invalid/${index}"\n`,
    ).join("");
    put("content", profile(`name: "A"\nhandles:\n${many}`));
    expect(problems(() => loadProfile({ root, env: {} }))[0]).toContain("at most 10");
  });

  test("unknown keys are listed, never dropped", () => {
    put(
      "content",
      profile(
        'name: "A"\nmood: calm\nhandles:\n  - label: "A"\n    url: "https://a.invalid"\n    note: x\n',
      ),
    );
    expect(loadProfile({ root, env: {} }).unknownKeys).toEqual(["mood", "handles[0].note"]);
  });

  test("a file that is not UTF-8 is refused", () => {
    put("content", new Uint8Array([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0xfe]));
    expect(problems(() => loadProfile({ root, env: {} }))).toEqual([
      "content/about.md: is not valid UTF-8",
    ]);
  });

  test("an oversized file is refused", () => {
    put("content", "a".repeat(800_001));
    expect(problems(() => loadProfile({ root, env: {} }))[0]).toContain("larger than");
  });
});

describe("loadProfile symbolic links", () => {
  test("a symbolic link as content/about.md is refused", () => {
    writeFileSync(join(root, "elsewhere.md"), profile('name: "A"\n'));
    symlinkSync(join(root, "elsewhere.md"), join(root, "content", "about.md"));
    expect(problems(() => loadProfile({ root, env: {} }))).toEqual([
      "content/about.md: must not be or sit below a symbolic link",
    ]);
  });

  test("a symbolic link as the content directory is refused", () => {
    rmSync(join(root, "content"), { recursive: true });
    mkdirSync(join(root, "other"));
    writeFileSync(join(root, "other", "about.md"), profile('name: "A"\n'));
    symlinkSync(join(root, "other"), join(root, "content"));
    expect(problems(() => loadProfile({ root, env: {} }))[0]).toContain("symbolic link");
  });

  test("a symbolic link as fixtures/about.md is refused", () => {
    writeFileSync(join(root, "elsewhere.md"), profile('name: "A"\n'));
    symlinkSync(join(root, "elsewhere.md"), join(root, "fixtures", "about.md"));
    expect(problems(() => loadProfile({ root, env: { MYBLOG_CONTENT: "fixtures" } }))[0]).toContain(
      "fixtures/about.md: must not be or sit below a symbolic link",
    );
  });
});
