import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadResume } from "@myblog/content/resume";
import {
  bombPdf,
  dagPdf,
  encryptedPdf,
  LEAK_MARKERS,
  largePdf,
  leakyPdf,
  sharedSubtreePdf,
} from "../../../fixtures/resume-adversarial.ts";
import { samplePdf } from "../../../fixtures/resume-pdf.ts";
import {
  CHECK_TIMEOUT_MS,
  checkPdf,
  compareResume,
  readDeclared,
  TOO_COMPLEX,
} from "./resume-check.ts";

const SHA = "b".repeat(64);

const SLOW = 30_000;

describe("checkPdf", () => {
  test("a good file comes back sanitized with its page count", async () => {
    const result = await checkPdf(await samplePdf(2));
    expect(result.ok && result.pages).toBe(2);
    expect(result.ok && result.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
  test("a leaky file comes back without any marker", async () => {
    const result = await checkPdf(leakyPdf());
    if (!result.ok) throw new Error(result.reason);
    const raw = new TextDecoder("latin1").decode(result.pdf);
    for (const marker of LEAK_MARKERS) expect(raw).not.toContain(marker);
  });
  test("an encrypted file is refused with the upload instruction", async () => {
    expect(await checkPdf(encryptedPdf())).toEqual({
      ok: false,
      reason: "the PDF is encrypted; upload an unencrypted copy",
    });
  });
  test(
    "a page tree DAG is refused as too complex within the limit",
    async () => {
      const started = performance.now();
      expect(await checkPdf(dagPdf(40), { timeoutMs: 3000 })).toEqual({
        ok: false,
        reason: TOO_COMPLEX,
      });
      expect(performance.now() - started).toBeLessThan(6000);
    },
    SLOW,
  );
  test(
    "a shared subtree is refused as too complex within the limit",
    async () => {
      const started = performance.now();
      expect(await checkPdf(sharedSubtreePdf(30), { timeoutMs: 3000 })).toEqual({
        ok: false,
        reason: TOO_COMPLEX,
      });
      expect(performance.now() - started).toBeLessThan(6000);
    },
    SLOW,
  );
  test(
    "a decompression bomb is refused under the production memory cap and a modest object stream is not",
    async () => {
      const started = performance.now();
      const refused = await checkPdf(bombPdf(1500));
      expect(refused).toEqual({ ok: false, reason: TOO_COMPLEX });
      expect(performance.now() - started).toBeLessThan(CHECK_TIMEOUT_MS + 2_000);
      expect((await checkPdf(bombPdf(32))).ok).toBe(true);
    },
    SLOW,
  );
  test(
    "the production limits refuse a DAG within ten seconds and the next call still works",
    async () => {
      const started = performance.now();
      expect(await checkPdf(dagPdf(40))).toEqual({ ok: false, reason: TOO_COMPLEX });
      expect(performance.now() - started).toBeLessThan(12_000);
      expect((await checkPdf(await samplePdf(1))).ok).toBe(true);
    },
    SLOW,
  );
  test("a child that outlives the wall clock is killed and reported as too complex", async () => {
    expect(await checkPdf(await samplePdf(1), { timeoutMs: 1 })).toEqual({
      ok: false,
      reason: TOO_COMPLEX,
    });
  });
  test(
    "a file at the page cap still passes under the production limits",
    async () => {
      const result = await checkPdf(await samplePdf(200));
      expect(result.ok && result.pages).toBe(200);
    },
    SLOW,
  );
  test(
    "a 4 MiB page stream crosses the child pipe intact",
    async () => {
      const input = await largePdf(4);
      const result = await checkPdf(input);
      expect(result.ok && result.size).toBeGreaterThan(4 * 1024 * 1024);
      expect(result.ok && result.pages).toBe(1);
    },
    SLOW,
  );
  test("a missing worker script trips the invariant", async () => {
    const here = process.cwd();
    const saved = process.env.RESUME_WORKER;
    delete process.env.RESUME_WORKER;
    process.chdir(tmpdir());
    try {
      await expect(checkPdf(await samplePdf(1))).rejects.toThrow("resume-worker.ts was not found");
    } finally {
      process.chdir(here);
      if (saved !== undefined) process.env.RESUME_WORKER = saved;
    }
  });
  test("a non positive limit trips the invariant", async () => {
    await expect(checkPdf(await samplePdf(1), { timeoutMs: 0 })).rejects.toThrow("positive");
    await expect(checkPdf(await samplePdf(1), { memoryKiB: 0 })).rejects.toThrow("positive");
  });
  test("a child that cannot start under the cap fails closed", async () => {
    expect(await checkPdf(await samplePdf(1), { memoryKiB: 4096 })).toEqual({
      ok: false,
      reason: TOO_COMPLEX,
    });
  });
});

describe("compareResume", () => {
  const active = { sha256: SHA, pages: 2, sanitized: true };
  test("no difference when the declaration matches the active PDF", () => {
    expect(compareResume({ sha256: SHA, pages: 2 }, active)).toEqual([]);
  });
  test("flags a different digest and a different page count", () => {
    const found = compareResume({ sha256: "c".repeat(64), pages: 3 }, active);
    expect(found).toHaveLength(2);
    expect(found.join(" ")).toContain("digest");
    expect(found.join(" ")).toContain("pages");
  });
  test("flags a resume.yaml that declares no PDF while one is active", () => {
    expect(compareResume(undefined, active)).toEqual([
      "content/resume.yaml declares no pdf block, so the active PDF is unpaired",
    ]);
  });
  test("flags a declaration with no active PDF", () => {
    expect(compareResume({ sha256: SHA, pages: 2 }, undefined)).toEqual([
      "content/resume.yaml declares a PDF but none is active",
    ]);
  });
  test("nothing to compare when neither side exists", () => {
    expect(compareResume(undefined, undefined)).toEqual([]);
  });
});

describe("compareResume with an unchecked active row", () => {
  test("an active row with no stored inspection is never all clear", () => {
    const found = compareResume(undefined, { sha256: SHA, pages: null, sanitized: false });
    expect(found.join(" ")).toContain("did not pass the upload check");
  });
  test("it is flagged even when the declared digest matches", () => {
    const found = compareResume(
      { sha256: SHA, pages: 2 },
      { sha256: SHA, pages: null, sanitized: false },
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("did not pass the upload check");
  });
});

describe("readDeclared", () => {
  const withRoot = (yaml: string | undefined, run: (root: string) => void) => {
    const root = mkdtempSync(join(tmpdir(), "resume-root-"));
    try {
      if (yaml !== undefined) {
        mkdirSync(join(root, "content"));
        writeFileSync(join(root, "content", "resume.yaml"), yaml);
      }
      run(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  test("a malformed content/resume.yaml becomes an error value, not a throw", () => {
    withRoot("name: [unclosed\nentries: nope: :", (root) => {
      const read = readDeclared(() => loadResume({ root, env: {} }));
      expect(read.ok).toBe(false);
      expect(!read.ok && read.error.length).toBeGreaterThan(0);
    });
  });
  test("a valid file with a pdf block gives the declared digest and pages", () => {
    const yaml = `name: Sample Person\nupdated: 2026-01-15\npdf:\n  sha256: ${SHA}\n  pages: 2\nentries:\n  - kind: skill\n    title: Sample skill\n`;
    withRoot(yaml, (root) => {
      expect(readDeclared(() => loadResume({ root, env: {} }))).toEqual({
        ok: true,
        declared: { sha256: SHA, pages: 2 },
      });
    });
  });
  test("no file declares nothing", () => {
    withRoot(undefined, (root) => {
      const read = readDeclared(() => loadResume({ root, env: { MYBLOG_CONTENT: "" } }));
      expect(read.ok && read.declared).toBeUndefined();
    });
  });
});
