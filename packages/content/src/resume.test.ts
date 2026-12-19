import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentError } from "./load";
import { loadResume, parseResume } from "./resume";

const SHA = "a".repeat(64);
const VALID = `name: Sample Person
updated: 2026-01-15
pdf:
  sha256: ${SHA}
  pages: 2
entries:
  - kind: role
    title: Sample Engineer
    start: 2024-03
    end: present
    evidence:
      - label: Sample
        href: /writing/sample
`;

let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "resume-"));
  mkdirSync(join(root, "content"), { recursive: true });
  mkdirSync(join(root, "fixtures"), { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function problems(run: () => unknown): readonly string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof ContentError) return error.problems;
    throw error;
  }
  throw new Error("expected a ContentError");
}

describe("parseResume", () => {
  test("reads a valid file", () => {
    const resume = parseResume(VALID, "r.yaml");
    expect(resume.name).toBe("Sample Person");
    expect(resume.pdf).toEqual({ sha256: SHA, pages: 2 });
    expect(resume.entries[0]).toMatchObject({ kind: "role", start: "2024-03", end: "present" });
    expect(resume.entries[0]?.evidence).toEqual([{ label: "Sample", href: "/writing/sample" }]);
  });
  test("the pdf block is optional", () => {
    expect(parseResume("name: A\nupdated: 2026-01\nentries: []\n", "r.yaml").pdf).toBeUndefined();
  });
  test("lists every problem at once", () => {
    const found = problems(() =>
      parseResume(
        "name: A\nupdated: soon\npdf:\n  sha256: nope\n  pages: 0\nentries:\n  - kind: hobby\n    title: T\n  - kind: role\n    title: T\n    end: present-ish\n    evidence:\n      - label: L\n        href: http://insecure.example\n",
        "r.yaml",
      ),
    );
    expect(found.length).toBeGreaterThanOrEqual(5);
    expect(found.join("\n")).toContain("updated must be");
    expect(found.join("\n")).toContain("pdf.sha256");
    expect(found.join("\n")).toContain("pdf.pages");
    expect(found.join("\n")).toContain("kind must be one of");
    expect(found.join("\n")).toContain("href must be a path or an https URL");
  });
  test("refuses a protocol-relative or script link", () => {
    for (const href of ["//evil.example", "javascript:alert(1)"]) {
      const text = `name: A\nupdated: 2026-01\nentries:\n  - kind: role\n    title: T\n    evidence:\n      - label: L\n        href: "${href}"\n`;
      expect(problems(() => parseResume(text, "r.yaml")).join("\n")).toContain("href must be");
    }
  });
  test("refuses text that is not a mapping or not YAML", () => {
    expect(problems(() => parseResume("- a\n- b\n", "r.yaml"))[0]).toContain("must be a mapping");
    expect(problems(() => parseResume("a: [\n", "r.yaml"))[0]).toContain("r.yaml");
  });
});

describe("loadResume", () => {
  test("prefers content/resume.yaml", () => {
    writeFileSync(join(root, "content", "resume.yaml"), VALID);
    writeFileSync(join(root, "fixtures", "resume.yaml"), VALID.replace("Sample Person", "Fixture"));
    const resume = loadResume({ root, env: {} });
    expect(resume?.origin).toBe("content");
    expect(resume?.name).toBe("Sample Person");
  });
  test("falls back to the fixture outside production", () => {
    writeFileSync(join(root, "fixtures", "resume.yaml"), VALID);
    expect(loadResume({ root, env: {} })?.origin).toBe("fixtures");
  });
  test("a production build without content gets nothing and never the fixture", () => {
    writeFileSync(join(root, "fixtures", "resume.yaml"), VALID);
    expect(loadResume({ root, env: { VERCEL_ENV: "production" } })).toBeUndefined();
  });
  test("a production build refuses the forced fixture", () => {
    expect(() =>
      loadResume({ root, env: { VERCEL_ENV: "production", MYBLOG_CONTENT: "fixtures" } }),
    ).toThrow("production");
  });
  test("an unknown MYBLOG_CONTENT value is refused", () => {
    expect(() => loadResume({ root, env: { MYBLOG_CONTENT: "x" } })).toThrow("MYBLOG_CONTENT");
  });
  test("a link in place of the file is refused", () => {
    writeFileSync(join(root, "elsewhere.yaml"), VALID);
    symlinkSync(join(root, "elsewhere.yaml"), join(root, "content", "resume.yaml"));
    expect(problems(() => loadResume({ root, env: {} }))[0]).toContain("regular file");
  });
  test("an oversized file is refused", () => {
    writeFileSync(join(root, "content", "resume.yaml"), `name: ${"x".repeat(200_001)}\n`);
    expect(problems(() => loadResume({ root, env: {} }))[0]).toContain("larger than");
  });
});
