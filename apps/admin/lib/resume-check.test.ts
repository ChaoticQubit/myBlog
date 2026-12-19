import { describe, expect, test } from "bun:test";
import {
  bombPdf,
  dagPdf,
  encryptedPdf,
  LEAK_MARKERS,
  leakyPdf,
  sharedSubtreePdf,
} from "../../../fixtures/resume-adversarial.ts";
import { samplePdf } from "../../../fixtures/resume-pdf.ts";
import { checkPdf, compareResume, TOO_COMPLEX } from "./resume-check.ts";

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
      expect(refused).toEqual({ ok: false, reason: "the PDF does not open" });
      expect(performance.now() - started).toBeLessThan(10_000);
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
