import { describe, expect, test } from "bun:test";
import { parseDoc } from "@myblog/blocks/parse";
import * as fc from "fast-check";
import config from "../next.config.ts";
import { MAX_ESSAY_BYTES, MAX_NOTE_BYTES, previousAddresses } from "./articles.ts";

const address = fc.constantFrom("a", "b", "c", "d", "e");

describe("the old addresses of an essay", () => {
  test("never hold the current one or a repeat", () => {
    expect(previousAddresses(["a"], ["a", "b"], "a")).toEqual(["b"]);
    expect(previousAddresses([], ["a", "a"], "b")).toEqual(["a"]);
    expect(previousAddresses(["x"], [], "y")).toEqual(["x"]);
  });

  test("do not depend on the saves made between two releases", () => {
    fc.assert(
      fc.property(
        fc.array(address, { minLength: 1 }),
        fc.array(address),
        address,
        (everLive, saves, last) => {
          const start = previousAddresses([], everLive, everLive.at(-1) as string);
          let held = start;
          for (const next of [...saves, last]) held = previousAddresses(held, everLive, next);
          const direct = previousAddresses(start, everLive, last);
          expect([...held].sort()).toEqual([...direct].sort());
        },
      ),
    );
  });
});

test("the size limit holds the largest essay the document parser accepts", () => {
  const long = (prefix: string, n: number) => `${prefix}${n}`.padEnd(100, "x");
  const note = { type: "note", noteId: long("n", 0) };
  const images = Array.from({ length: 4_999 }, (_, n) => ({
    id: long("i", n),
    type: "image",
    assetId: long("a", n),
    alt: "",
    size: "text",
  }));
  const doc = {
    version: 1,
    blocks: [
      { id: long("p", 0), type: "paragraph", content: Array(200_000).fill(note) },
      ...images,
    ],
  };
  expect(parseDoc(doc).ok).toBe(true);
  const notes = 50 * MAX_NOTE_BYTES;
  const bytes = Buffer.byteLength(JSON.stringify(doc)) + notes;
  expect(bytes).toBeGreaterThan(30_000_000);
  expect(bytes).toBeLessThan(MAX_ESSAY_BYTES);
});

test("the proxy keeps a whole essay save", () => {
  const kept = String(config.experimental?.proxyClientMaxBodySize);
  expect(kept).toMatch(/^\d+mb$/);
  expect(Number.parseInt(kept, 10) * 1024 * 1024).toBeGreaterThan(MAX_ESSAY_BYTES);
});
