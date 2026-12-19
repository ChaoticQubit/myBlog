import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishActivePdf } from "./resume-pdf";

let dir = "";
let outFile = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "resume-pdf-"));
  mkdirSync(join(dir, "public"));
  outFile = join(dir, "public", "resume.pdf");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const bytes = (text: string) => new TextEncoder().encode(text);
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const READER = { DATABASE_URL_WEB_READER: "postgres://web_reader:x@db:5432/postgres" };

describe("publishActivePdf", () => {
  test("copies the one active row byte for byte", async () => {
    const content = bytes("%PDF-1.7\nactive revision\n");
    const outcome = await publishActivePdf({
      outFile,
      env: READER,
      readActive: async () => [{ sha256: sha(content), content }],
    });
    expect(outcome).toBe("copied");
    expect(new Uint8Array(readFileSync(outFile))).toEqual(content);
  });
  test("with no active row it removes a stale file and reports absent", async () => {
    writeFileSync(outFile, "%PDF-1.7\nold\n");
    expect(await publishActivePdf({ outFile, env: READER, readActive: async () => [] })).toBe(
      "absent",
    );
    expect(existsSync(outFile)).toBe(false);
  });
  test("a digest that does not match the bytes fails and leaves no file", async () => {
    writeFileSync(outFile, "%PDF-1.7\nold\n");
    const content = bytes("%PDF-1.7\nx\n");
    await expect(
      publishActivePdf({
        outFile,
        env: READER,
        readActive: async () => [{ sha256: "0".repeat(64), content }],
      }),
    ).rejects.toThrow("digest");
    expect(existsSync(outFile)).toBe(false);
  });
  test("bytes without the PDF header fail", async () => {
    const content = bytes("<html>");
    await expect(
      publishActivePdf({
        outFile,
        env: READER,
        readActive: async () => [{ sha256: sha(content), content }],
      }),
    ).rejects.toThrow("%PDF-");
    expect(existsSync(outFile)).toBe(false);
  });
  test("two active rows are an invariant failure", async () => {
    const content = bytes("%PDF-1.7\nx\n");
    const row = { sha256: sha(content), content };
    await expect(
      publishActivePdf({ outFile, env: READER, readActive: async () => [row, row] }),
    ).rejects.toThrow("one active");
  });
  test("without a reader URL a local build skips and removes a stale file", async () => {
    writeFileSync(outFile, "%PDF-1.7\nold\n");
    const outcome = await publishActivePdf({
      outFile,
      env: {},
      readActive: async () => {
        throw new Error("must not read");
      },
    });
    expect(outcome).toBe("skipped");
    expect(existsSync(outFile)).toBe(false);
  });
  test("a production build without a reader URL fails", async () => {
    await expect(
      publishActivePdf({
        outFile,
        env: { VERCEL_ENV: "production" },
        readActive: async () => [],
      }),
    ).rejects.toThrow("DATABASE_URL_WEB_READER");
  });
  const unreachable = async () => {
    throw new Error("connect ECONNREFUSED");
  };
  test("an unreachable database skips a local build and removes a stale file", async () => {
    writeFileSync(outFile, "%PDF-1.7\nold\n");
    expect(await publishActivePdf({ outFile, env: READER, readActive: unreachable })).toBe(
      "skipped",
    );
    expect(existsSync(outFile)).toBe(false);
  });
  test("an unreachable database fails a production build and a REQUIRE_DB build", async () => {
    for (const extra of [{ VERCEL_ENV: "production" }, { REQUIRE_DB: "1" }]) {
      await expect(
        publishActivePdf({ outFile, env: { ...READER, ...extra }, readActive: unreachable }),
      ).rejects.toThrow("ECONNREFUSED");
    }
  });
});
