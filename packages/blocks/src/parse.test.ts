import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { validDoc } from "./doc.arbitrary";
import { parseDoc } from "./parse";

const doc = (...blocks: unknown[]) => ({ version: 1, blocks });
const t = (text: string) => ({ type: "text", text });
const p = (id: string, ...content: unknown[]) => ({ id, type: "paragraph", content });
const link = (href: string) => ({ type: "link", href, content: [t("x")] });
const quote = (id: string, ...children: unknown[]) => ({ id, type: "quote", children });
const image = { id: "i", type: "image", assetId: "a1", alt: "", size: "text" };
const embed = { id: "e", type: "embed", provider: "youtube", videoId: "dQw4w9WgXcQ", title: "T" };
const code = { id: "c", type: "code", language: "ts", code: "x" };
const table = (align: unknown[], header: unknown[], rows: unknown[]) => ({
  id: "t",
  type: "table",
  align,
  header,
  rows,
});

function problems(value: unknown) {
  const result = parseDoc(value);
  expect(result.ok).toBe(false);
  return result.ok ? [] : result.problems;
}

function rejects(value: unknown, path: string, reason: RegExp) {
  expect(problems(value)).toContainEqual({ path, reason: expect.stringMatching(reason) });
}

const accepts = (value: unknown) => expect(parseDoc(value)).toMatchObject({ ok: true });

describe("shape", () => {
  test("accepts an empty document and a decorative image", () => {
    accepts(doc());
    accepts(doc(image));
  });

  test("rejects anything that is not a version 1 document", () => {
    for (const value of [null, 1, "x", [], {}]) problems(value);
    rejects({ version: 2, blocks: [] }, "version", /1/);
    rejects({ version: 1 }, "blocks", /list/);
  });

  test("rejects unknown block types, inline types and keys", () => {
    for (const type of ["html", "toString", "__proto__", 3]) {
      rejects(doc({ id: "a", type }), "blocks[0].type", /block type/);
    }
    rejects(doc(p("a", { type: "html" })), "blocks[0].content[0].type", /inline type/);
    rejects({ ...doc(), extra: 1 }, "extra", /unknown key/);
    rejects(doc({ ...p("a"), html: "<b>" }), "blocks[0].html", /unknown key/);
    rejects(doc(p("a", { ...t("x"), style: "" })), "blocks[0].content[0].style", /unknown key/);
    rejects(
      JSON.parse('{"version":1,"blocks":[{"id":"a","type":"divider","__proto__":{}}]}'),
      "blocks[0].__proto__",
      /unknown key/,
    );
  });

  test("rejects duplicate block ids at any depth", () => {
    rejects(doc(p("a"), quote("q", p("a"))), "blocks[1].children[0].id", /already/);
  });

  test("rejects empty or badly shaped ids", () => {
    for (const id of ["", " ", "a b", "a/b", "x".repeat(101), 4, undefined]) {
      rejects(doc({ id, type: "divider" }), "blocks[0].id", /id/);
    }
    rejects(doc({ ...image, assetId: "../x" }), "blocks[0].assetId", /id/);
    rejects(doc(p("a", { type: "note", noteId: "" })), "blocks[0].content[0].noteId", /id/);
  });

  test("keeps heading levels to 2 through 6", () => {
    for (const level of [2, 6]) accepts(doc({ id: "h", type: "heading", level, content: [] }));
    for (const level of [1, 7, 2.5, "2"]) {
      rejects(doc({ id: "h", type: "heading", level, content: [] }), "blocks[0].level", /2 to 6/);
    }
  });

  test("requires an alt key on an image", () => {
    const { alt: _, ...bare } = image;
    rejects(doc(bare), "blocks[0].alt", /string/);
  });

  test("checks code languages and video ids", () => {
    accepts(doc({ ...code, language: null }));
    accepts(doc(embed));
    for (const language of ["", "a b", 'x"y']) {
      rejects(doc({ ...code, language }), "blocks[0].language", /language/);
    }
    for (const videoId of ["", "a/b", "a?b=1", "https://x", "x".repeat(65)]) {
      rejects(doc({ ...embed, videoId }), "blocks[0].videoId", /video id/);
    }
  });

  test("checks marks", () => {
    for (const marks of [["underline"], ["bold", "bold"], "bold"]) {
      problems(doc(p("a", { ...t("x"), marks })));
    }
  });

  test("rejects empty text and text a jsonb column cannot hold", () => {
    rejects(doc(p("a", t(""))), "blocks[0].content[0].text", /empty/);
    for (const bad of ["a\u0000", "\ud800"]) {
      rejects(doc(p("a", t(bad))), "blocks[0].content[0].text", /Unicode/);
      rejects(doc({ ...code, code: bad }), "blocks[0].code", /Unicode/);
    }
  });

  test("checks table widths and alignment", () => {
    const cell = [t("x")];
    accepts(doc(table([null], [cell], [[cell]])));
    rejects(doc(table([null], [cell], [[cell, cell]])), "blocks[0].rows[0]", /header/);
    rejects(doc(table([null, "left"], [cell], [])), "blocks[0].align", /header/);
    rejects(doc(table(["top"], [cell], [])), "blocks[0].align[0]", /left/);
    rejects(doc(table([], [], [[], []])), "blocks[0].header", /at least one/);
  });
});

describe("links", () => {
  const good = [
    "https://example.com/a?b=1#c",
    "HTTP://example.com",
    "mailto:a@example.com",
    "/",
    "/writing/x#y",
    "#x",
    "#what-a-saved-link-keeps-2",
    "#日本語",
    `#${"a".repeat(100)}`,
  ];
  const bad = [
    "",
    "//evil.com",
    "/\\evil.com",
    "\\\\evil.com",
    "javascript:alert(1)",
    "data:text/html,x",
    "ftp://x",
    "https:evil.com",
    "writing/x",
    "#",
    "#a b",
    "#a_b",
    "#a/b",
    "#a?b",
    "#%61",
    "#x\n",
    `#${"a".repeat(101)}`,
    " https://x.com",
    "https://x.com/\n",
    "/a\tb",
    "https://user:pass@x.com",
    "https://user@x.com",
    "https://",
  ];

  test("accepts http, https, mailto and site paths", () => {
    for (const href of good) accepts(doc(p("a", link(href))));
  });

  test("rejects everything else", () => {
    for (const href of bad) rejects(doc(p("a", link(href))), "blocks[0].content[0].href", /./);
  });

  test("rejects a link inside a link", () => {
    const nested = { type: "link", href: "/", content: [link("/")] };
    rejects(doc(p("a", nested)), "blocks[0].content[0].content[0].type", /link/);
  });
});

describe("limits", () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `d${i}`, type: "divider" }));

  test("200,000 characters of text in total", () => {
    accepts(doc(p("a", t("x".repeat(100_000))), p("b", t("x".repeat(100_000)))));
    const over = doc(p("a", t("x".repeat(100_000))), { ...code, code: "x".repeat(100_000) });
    rejects(over, "blocks[1].code", /200000/);
  });

  test("breaks and notes count, so inline nodes are bounded", () => {
    const breaks = Array.from({ length: 200_001 }, () => ({ type: "break" }));
    rejects(doc(p("a", ...breaks)), "blocks[0].content", /200000/);
  });

  test("5,000 blocks across the whole tree", () => {
    accepts(doc(...many(5_000)));
    rejects(doc(...many(5_001)), "blocks", /5000 blocks/);
    rejects(doc(quote("q", ...many(5_000))), "blocks[0].children", /5000 blocks/);
  });

  test("5,000 list and task items", () => {
    const items = Array.from({ length: 5_001 }, () => ({ checked: true, content: [] }));
    rejects(doc({ id: "k", type: "tasks", items }), "blocks[0].items", /5000 items/);
  });

  test("5,000 table cells, header included, across tables", () => {
    const row = Array.from({ length: 50 }, () => []);
    const align = row.map(() => null);
    const rows = (n: number) => Array.from({ length: n }, () => row);
    accepts(doc(table(align, row, rows(99))));
    rejects(doc(table(align, row, rows(100))), "blocks[0].rows", /5000 table cells/);
    rejects(
      doc(table(align, row, rows(50)), { ...table(align, row, rows(50)), id: "u" }),
      "blocks[1].rows",
      /5000 table cells/,
    );
  });

  test("nesting depth 6", () => {
    const nest = (depth: number): unknown =>
      depth === 1 ? p("leaf") : quote(`q${depth}`, nest(depth - 1));
    accepts(doc(nest(6)));
    expect(problems(doc(nest(7)))[0]?.reason).toMatch(/6 levels/);
  });

  test("survives hostile depth and width without throwing", () => {
    let deep: unknown = p("leaf");
    let chain: unknown = t("x");
    for (let i = 0; i < 100_000; i += 1) {
      deep = quote(`q${i}`, deep);
      chain = { type: "link", href: "/", content: [chain] };
    }
    problems(doc(deep));
    problems(doc(p("a", chain)));
    problems({ version: 1, blocks: new Array(10_000_000) });
  });

  test("caps the number of problems", () => {
    const junk = Array.from({ length: 4_000 }, () => ({}));
    expect(problems(doc(...junk)).length).toBeLessThanOrEqual(100);
  });
});

describe("properties", () => {
  test("a valid document survives a JSON round trip unchanged", () => {
    fc.assert(
      fc.property(validDoc, (value) => {
        const parsed = parseDoc(JSON.parse(JSON.stringify(value)));
        expect(parsed).toStrictEqual({ ok: true, doc: value as never });
      }),
    );
  });

  test("returns a copy, not the input", () => {
    const value = doc(p("a", t("x")));
    const result = parseDoc(value);
    if (!result.ok) throw new Error("rejected");
    expect(result.doc as unknown).not.toBe(value);
    expect(result.doc.blocks[0] as unknown).not.toBe(value.blocks[0]);
  });

  test("no JSON value makes it throw", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        parseDoc(value);
      }),
    );
  });

  test("no damaged document makes it throw, and what it accepts is stable", () => {
    const damage = (value: unknown, target: number, junk: unknown, at: { n: number }): unknown => {
      if (at.n++ === target) return junk;
      if (Array.isArray(value)) return value.map((item) => damage(item, target, junk, at));
      if (typeof value !== "object" || value === null) return value;
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, damage(item, target, junk, at)]),
      );
    };
    fc.assert(
      fc.property(validDoc, fc.nat(200), fc.jsonValue(), (value, target, junk) => {
        const result = parseDoc(damage(value, target, junk, { n: 0 }));
        if (result.ok) expect(parseDoc(result.doc)).toStrictEqual(result);
      }),
      { numRuns: 500 },
    );
  });
});
