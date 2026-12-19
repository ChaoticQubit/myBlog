import { describe, expect, test } from "bun:test";
import { canonicalPath } from "./canonical-path";

describe("canonicalPath", () => {
  test("decodes every percent-encoded unreserved character", () => {
    expect(canonicalPath("/writing/where%2Ddoes%2dan%5Fagent%7Ewake%2Eup")).toBe(
      "/writing/where-does-an_agent~wake.up",
    );
    expect(canonicalPath("/%41%7a%30")).toBe("/Az0");
  });

  test("keeps reserved and non-ASCII escapes encoded, with uppercase hex", () => {
    expect(canonicalPath("/a%2fb%2Fc%3f%23%25%20")).toBe("/a%2Fb%2Fc%3F%23%25%20");
    expect(canonicalPath("/caf%c3%a9")).toBe("/caf%C3%A9");
  });

  test("leaves malformed escapes and already canonical paths alone", () => {
    expect(canonicalPath("/a%zz%2")).toBe("/a%zz%2");
    expect(canonicalPath("/")).toBe("/");
    expect(canonicalPath("/writing/where-does-an-agent-wake-up")).toBe(
      "/writing/where-does-an-agent-wake-up",
    );
  });

  test("does not change letter case", () => {
    expect(canonicalPath("/WRITING/Where")).toBe("/WRITING/Where");
  });

  test("is idempotent", () => {
    const once = canonicalPath("/a%2Db%2fc%C3%a9%2e");
    expect(canonicalPath(once)).toBe(once);
  });
});
