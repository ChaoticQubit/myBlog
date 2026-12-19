import { describe, expect, test } from "bun:test";
import { readContactLinks, toContactLink } from "./contact-links";

const UNREACHABLE = "postgres://web_reader:x@127.0.0.1:1/postgres";

describe("readContactLinks policy", () => {
  test("an unset URL outside production is an empty list", async () => {
    expect(await readContactLinks({})).toEqual([]);
  });

  test("an empty URL outside production is an empty list", async () => {
    expect(await readContactLinks({ DATABASE_URL_WEB_READER: "" })).toEqual([]);
  });

  test("an unset URL in a production build fails the build", async () => {
    await expect(readContactLinks({ VERCEL_ENV: "production" })).rejects.toThrow(
      "DATABASE_URL_WEB_READER must be set in a production build",
    );
  });

  test("a preview build with no URL is an empty list", async () => {
    expect(await readContactLinks({ VERCEL_ENV: "preview" })).toEqual([]);
  });

  test("a URL that cannot be reached always fails, in production or not", async () => {
    for (const env of [{}, { VERCEL_ENV: "production" }]) {
      await expect(
        readContactLinks({ ...env, DATABASE_URL_WEB_READER: UNREACHABLE }),
      ).rejects.toThrow();
    }
  });
});

describe("toContactLink", () => {
  test("keeps an https link and a mailto link", () => {
    expect(toContactLink({ kind: "github", label: "Code", url: "https://a.invalid/x" })).toEqual({
      kind: "github",
      label: "Code",
      url: "https://a.invalid/x",
    });
    expect(toContactLink({ kind: "email", label: "Mail", url: "mailto:a@a.invalid" }).url).toBe(
      "mailto:a@a.invalid",
    );
  });

  test("refuses anything that is not a labelled https or mailto link", () => {
    const bad = [
      null,
      "x",
      { kind: "web", label: "", url: "https://a.invalid" },
      { kind: "web", label: "A", url: "http://a.invalid" },
      { kind: "web", label: "A", url: "javascript:alert(1)" },
      { kind: "web", label: "A", url: "https://a.invalid/a b" },
      { kind: "web", label: "A", url: 5 },
      { kind: 5, label: "A", url: "https://a.invalid" },
    ];
    for (const row of bad) expect(() => toContactLink(row)).toThrow();
  });
});
