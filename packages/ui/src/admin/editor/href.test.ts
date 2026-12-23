import { expect, test } from "bun:test";
import { isSafeHref } from "@myblog/blocks/parse";
import * as fc from "fast-check";
import { linkable } from "./href";

const ADDRESSES = [
  "https://example.com/a?b=1#c",
  "http://example.com",
  "HTTPS://EXAMPLE.COM",
  "mailto:sample@example.com",
  "/writing/one",
  "/",
  "#a-heading",
  "#überschrift",
  "",
  "#",
  "#a b",
  `#${"a".repeat(101)}`,
  "//example.com/x",
  "/\\example.com",
  "/a\\b",
  "/a\nb",
  "https://a\tb.com",
  "https://user@example.com",
  "https://user:pass@example.com",
  "https://",
  "example.com",
  "www.example.com",
  "javascript:alert(1)",
  "data:text/html,x",
  "ftp://example.com",
  "tel:123",
  " https://example.com",
  "https://exa mple.com",
  "https:///nohost",
];

test("the link box and the schema refuse exactly what the server refuses", () => {
  for (const address of ADDRESSES) {
    expect([address, linkable(address)]).toEqual([address, isSafeHref(address)]);
  }
  expect(ADDRESSES.filter(linkable).length).toBe(9);
});

test("agrees with the server on arbitrary addresses", () => {
  const start = fc.constantFrom("", "/", "#", "//", "https://", "http://", "mailto:", "x:");
  const rest = fc.string({ unit: "binary", maxLength: 20 });
  const piece = fc.constantFrom("a", ".", "@", ":", "\\", " ", "/", "%", "[", "]", "?", "é", "-");
  const tail = fc.oneof(rest, fc.string({ unit: piece, maxLength: 20 }));
  fc.assert(
    fc.property(start, tail, (head, end) => linkable(head + end) === isSafeHref(head + end)),
    { numRuns: 5000 },
  );
});
