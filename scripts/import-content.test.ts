import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as fc from "fast-check";
import { checkTarget, insert, parseArgs } from "./import-content";
import {
  convert,
  differences,
  inlineFootnotes,
  visibleSource,
  visibleStored,
} from "./import-content-doc";
import type { Table } from "./import-content-items";
import { readSource } from "./import-content-source";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function folder(files: Record<string, string | Uint8Array>, name = "content"): string {
  const root = mkdtempSync(join(tmpdir(), "import-"));
  roots.push(root);
  mkdirSync(join(root, name));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name, path)), { recursive: true });
    writeFileSync(join(root, name, path), body);
  }
  return join(root, name);
}

const essay = (slug: string, extra = "", body = "Words.") =>
  `---\ntitle: T\nslug: ${slug}\nsummary: S\nstatus: published\ndate: 2026-01-02\n${extra}---\n\n${body}\n`;

describe("arguments", () => {
  test("accept a folder, the local target and --write", () => {
    expect(parseArgs(["--from", "content", "--target", "local"])).toEqual({
      from: "content",
      write: false,
    });
    expect(parseArgs(["--target", "local", "--write", "--from", "fixtures"])).toEqual({
      from: "fixtures",
      write: true,
    });
  });

  test.each([
    [[]],
    [["--from", "content"]],
    [["--from", "content", "--target", "prod"]],
    [["--from", "content", "--target", "local", "--force"]],
    [["--target", "local", "--from"]],
  ])("refuse %j", (argv) => {
    expect(() => parseArgs(argv)).toThrow("usage:");
  });

  test("refuse a database that is not on this machine, without printing the address", () => {
    const at = (url: string) => () => checkTarget({ DATABASE_URL_OWNER_ADMIN: url });
    expect(at("postgres://owner_admin:pw@db.example.com:5432/postgres")).toThrow(
      "DATABASE_URL_OWNER_ADMIN must point at a local host",
    );
    expect(() => checkTarget({})).toThrow("DATABASE_URL_OWNER_ADMIN is not set");
    expect(at("postgres://owner_admin:pw@db:5432/postgres")).not.toThrow();
  });
});

test("writing to a table the import does not own trips an assertion", async () => {
  await expect(insert({} as never, "settings" as Table, [{}])).rejects.toThrow(
    "the import does not write the table settings",
  );
});

describe("reading the folder", () => {
  test("takes only a folder named content or fixtures", () => {
    expect(() => readSource(folder({}, "drafts"))).toThrow("named content or fixtures");
    expect(() => readSource(join(folder({}), "..", "fixtures"))).toThrow("not a folder");
  });

  test("never falls back to the fixtures for an empty content folder", () => {
    const from = folder({});
    mkdirSync(join(from, "..", "fixtures", "essays"), { recursive: true });
    writeFileSync(join(from, "..", "fixtures", "essays", "sample.md"), essay("sample"));
    expect(readSource(from).items).toEqual([]);
  });

  test("reads drafts and hidden entries, which the site loaders leave out", () => {
    const from = folder({
      "writing/a.md": essay("a").replace("status: published", "status: draft"),
      "unfinished/u.md":
        "---\ntitle: U\nslug: u\nquestion: Q\nstatus: paused\nlast_touched: 2026-01-02\n---\n\nHidden.\n",
    });
    expect(readSource(from).items.map((item) => item.name)).toEqual(["article a", "unfinished u"]);
  });

  test("names every file it cannot read, without quoting it", () => {
    const from = folder({
      "writing/yaml.md": "---\ntitle: [SECRET-TEXT\n---\nbody\n",
      "writing/bytes.md": new Uint8Array([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0xfe]),
      "privacy.md": new Uint8Array([0xff]),
      "resume.yaml": "name: N\nentries: 3\n",
      "about.md": "no front matter\n",
    });
    let message = "";
    try {
      readSource(from);
    } catch (error) {
      message = (error as Error).message;
    }
    for (const file of ["yaml.md", "bytes.md", "privacy.md", "resume.yaml", "about.md"]) {
      expect(message).toContain(file);
    }
    expect(message).toContain("nothing was written");
    expect(message).not.toContain("SECRET-TEXT");
  });

  test("refuses a privacy page that is a link, and lists files no loader reads", () => {
    const linked = folder({ "other.md": "x" });
    symlinkSync(join(linked, "other.md"), join(linked, "privacy.md"));
    expect(() => readSource(linked)).toThrow("privacy.md: must be a regular file");

    const extra = folder({ "writing/a.md": essay("a"), "img/photo.png": "x", ".DS_Store": "x" });
    symlinkSync(join(extra, "writing", "a.md"), join(extra, "writing", "b.md"));
    expect(readSource(extra).warnings).toEqual([
      "content/img/photo.png: not imported: no loader reads this file",
      "content/writing/b.md: not imported: no loader reads this file",
    ]);
  });
});

const RICH = [
  "## Head `code`",
  "Text with a [link](https://example.com), a [ref][r], an [unsafe](javascript:x) one,",
  "https://example.com/bare and www.example.com too.<x-br />Next\\",
  "line ![alt](pic.png) <span>kept</span> ~~gone~~.",
  "[r]: /about",
  "> [!warning]\n> Careful.",
  "> Said.\n>\n> <x-cite/> [Someone](https://example.com/someone)",
  "- [ ] task\n\n      inside\n- plain\n  1. nested",
  "| a | b |\n|---|---|\n| 1 | 2 | 3 |",
  "```ts\nconst a = 1;\n```",
  '```js caption="Cap"\nb();\n```',
  "<div>block html</div>",
  "[A video](youtube:abc123)",
  "Note[^one] and again[^one], other[^Two_x], empty[^void], missing[^gone].",
  "[^one]: First with [a link](https://example.com/n).\n\n    And a second paragraph.",
  "[^Two_x]: Second.",
  "[^void]:",
  "[^spare]: Never cited[^one].",
].join("\n\n");

const stored = (source: string) => {
  const read = convert(source);
  return { read, seen: visibleStored(read.doc, read.notes) };
};

describe("checking a conversion against the source", () => {
  test("agrees on every construct the converter changes with a warning", () => {
    const { read, seen } = stored(RICH);
    expect(differences(visibleSource(RICH, false), seen, read.renamed)).toEqual([]);
    expect(seen.codeBlocks).toBe(3);
    expect(seen.links).toBe(5);
    expect([...read.notes.keys()]).toEqual(["one", "two-x", "void", "spare"]);
    expect(read.renamed.get("two_x")).toBe("two-x");
    const inline = inlineFootnotes(read);
    expect(differences(visibleSource(RICH, true), visibleStored(inline.doc, new Map()))).toEqual(
      [],
    );
  });

  test("names lost text, code, links and notes without quoting them", () => {
    const source = "Keep SECRET-TEXT [x](/a).\n\n```\ny\n```\n\nn[^n]\n\n[^n]: SECRET-NOTE\n";
    const { read } = stored("Keep.");
    const found = differences(visibleSource(source, false), visibleStored(read.doc, new Map()));
    expect(found.join("\n")).toContain("visible text differs from character 4");
    expect(found).toContain("codeBlocks: source has 1, stored 0");
    expect(found).toContain("links: source has 1, stored 0");
    expect(found).toContain('note "n" was not stored with its text');
    expect(found.join("\n")).not.toContain("SECRET");
  });

  test("reports footnote ids that differ only in case", () => {
    const { read } = stored("a[^A] b[^a]\n\n[^A]: first\n\n[^a]: second\n");
    const messages = read.warnings.map((warning) => warning.message).join("\n");
    expect(messages).toContain("[^A] and [^a] differ only in case");
  });

  /**
   * The quote citation marker is left out on purpose: a footnote cited only in a citation is
   * dropped from it, which the numbered form reports as a difference and so stops the run.
   */
  test("agrees on random Markdown, in both forms", () => {
    const atoms = [
      ...["word", " ", "\n", "\n\n", "    ", "\r\n", "\t", "\\", "&amp;", "\u00a0", "\u0000"],
      ...["# ", "> ", "- ", "1. ", "[ ] ", "[x] ", "```\n", "`", "*", "**", "_", "~~", "---\n"],
      ...["[", "]", "(", ")", "(/a)", "<", ">", "<x-br />", "<x-p/>", "<div>", "</div>", "<br>"],
      ...["|", "| - |\n", "![", "!", "[!note]", "> [!tip]\n", "[x](/a)", "[y][r]", "[r]: /u\n"],
      ...["[^a]", "[^a]: ", "[^B_1]", "[^B_1]: ", "[^a.b]", "[^a.b]: ", "www.a.bc", "a@b.co"],
    ];
    const markdown = fc.array(fc.constantFrom(...atoms), { maxLength: 40 });
    fc.assert(
      fc.property(markdown, (parts) => {
        const source = parts.join("");
        const read = convert(source);
        const kept = visibleStored(read.doc, read.notes);
        expect(differences(visibleSource(source, false), kept, read.renamed)).toEqual([]);
        const inline = visibleStored(inlineFootnotes(read).doc, new Map());
        expect(differences(visibleSource(source, true), inline)).toEqual([]);
      }),
      { seed: 1, numRuns: 2_000 },
    );
  }, 60_000);
});
