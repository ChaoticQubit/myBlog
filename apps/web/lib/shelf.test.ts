import { describe, expect, test } from "bun:test";
import { loadShelf, toEntry } from "./shelf";

const FIXTURES = { MYBLOG_CONTENT: "fixtures" };

const row = {
  id: "7",
  kind: "book",
  title: "T",
  creator: null,
  url: "https://example.com/x",
  note: null,
  started_on: null,
  finished_on: null,
  position: 4,
};

describe("loadShelf with fixtures", () => {
  test("lists only public entries in position order", async () => {
    const titles = (await loadShelf(FIXTURES)).map((e) => e.title);
    expect(titles).not.toContain("Sample private game");
    expect(titles.slice(0, 3)).toEqual(["Sample book", "Sample film", "Sample game"]);
  });

  test("a link that is not https is dropped", async () => {
    const entries = await loadShelf(FIXTURES);
    expect(entries.find((e) => e.title === "Sample bad link film")?.url).toBeNull();
    expect(entries.find((e) => e.title === "Sample finished book")?.url).toBe(
      "https://example.com/book",
    );
  });

  test("falls back to fixtures with no database URL outside production", async () => {
    expect((await loadShelf({})).length).toBe(5);
  });

  test("a production build without a database URL fails", async () => {
    await expect(loadShelf({ VERCEL_ENV: "production" })).rejects.toThrow(
      "DATABASE_URL_WEB_READER is required",
    );
  });

  test("production never takes fixtures", async () => {
    await expect(loadShelf({ VERCEL_ENV: "production", MYBLOG_CONTENT: "fixtures" })).rejects.toThrow(
      "fixtures must not be used",
    );
  });

  test("an unknown MYBLOG_CONTENT value throws", async () => {
    await expect(loadShelf({ MYBLOG_CONTENT: "x" })).rejects.toThrow("MYBLOG_CONTENT");
  });
});

describe("toEntry", () => {
  test("converts the id and keeps https links", () => {
    expect(toEntry(row).id).toBe(7);
    expect(toEntry(row).url).toBe("https://example.com/x");
  });

  test("an unknown kind or an out of range position trips an assertion", () => {
    expect(() => toEntry({ ...row, kind: "song" })).toThrow("bad media kind");
    expect(() => toEntry({ ...row, position: 10000 })).toThrow("bad media position");
  });
});
