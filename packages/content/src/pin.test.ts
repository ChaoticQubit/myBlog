import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { commitUrl, isValidRange, parsePin, pinUrl } from "./pin";

const COMMIT = "530398b55ea0a82d34f536fed7d9ca768bbbf490";

function raw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "kill-resume",
    owner: "ChaoticQubit",
    repo: "troupekit",
    commit: COMMIT,
    path: "crates/troupekit/examples/kill_resume.rs",
    lines: { start: 180, end: 186 },
    label: "kill and resume",
    primary: true,
    ...overrides,
  };
}

describe("fixture pin", () => {
  test("yields the exact spec URL", () => {
    expect(pinUrl(parsePin(raw()))).toBe(
      "https://github.com/ChaoticQubit/troupekit/blob/530398b55ea0a82d34f536fed7d9ca768bbbf490/crates/troupekit/examples/kill_resume.rs#L180-L186",
    );
  });

  test("links the commit separately", () => {
    expect(commitUrl(parsePin(raw()))).toBe(
      `https://github.com/ChaoticQubit/troupekit/commit/${COMMIT}`,
    );
  });
});

describe("pinUrl shapes", () => {
  test("single-line pin uses one anchor", () => {
    const url = pinUrl(parsePin(raw({ lines: { start: 42, end: 42 } })));
    expect(url.endsWith("kill_resume.rs#L42")).toBe(true);
  });

  test("file-only pin has no fragment", () => {
    const { lines: _, ...rest } = raw();
    const url = pinUrl(parsePin(rest));
    expect(url).toBe(
      `https://github.com/ChaoticQubit/troupekit/blob/${COMMIT}/crates/troupekit/examples/kill_resume.rs`,
    );
  });

  test("Markdown path with lines gets plain=1 before the fragment", () => {
    const url = pinUrl(parsePin(raw({ path: "docs/DESIGN.md", lines: { start: 3, end: 9 } })));
    expect(url.endsWith("docs/DESIGN.md?plain=1#L3-L9")).toBe(true);
    const long = pinUrl(parsePin(raw({ path: "a/notes.markdown", lines: { start: 1, end: 1 } })));
    expect(long.endsWith("a/notes.markdown?plain=1#L1")).toBe(true);
  });

  test("Markdown path without lines has no plain=1", () => {
    const { lines: _, ...rest } = raw({ path: "README.md" });
    expect(pinUrl(parsePin(rest)).endsWith("/README.md")).toBe(true);
  });

  test("encodes each path segment and keeps the slashes", () => {
    const url = pinUrl(
      parsePin(raw({ path: "src/日本語/a b#c?.rs", lines: { start: 1, end: 2 } })),
    );
    expect(url).toBe(
      `https://github.com/ChaoticQubit/troupekit/blob/${COMMIT}/src/${encodeURIComponent("日本語")}/a%20b%23c%3F.rs#L1-L2`,
    );
  });

  test("Unicode path round trips through decoding", () => {
    const path = "café/naïve/файл.ts";
    const url = pinUrl(parsePin(raw({ path })));
    const tail = url.slice(`https://github.com/ChaoticQubit/troupekit/blob/${COMMIT}/`.length);
    expect(tail.split("#")[0]?.split("/").map(decodeURIComponent).join("/")).toBe(path);
  });
});

describe("parsePin accepts", () => {
  test("returns the validated fields", () => {
    const pin = parsePin(raw());
    expect(pin.owner).toBe("ChaoticQubit");
    expect(pin.repo).toBe("troupekit");
    expect(pin.commit as string).toBe(COMMIT);
    expect(pin.lines).toEqual({ start: 180, end: 186 });
    expect(pin.primary).toBe(true);
  });

  test("allows a missing lines field", () => {
    const { lines: _, ...rest } = raw();
    expect(parsePin(rest).lines).toBeUndefined();
  });

  test("allows dots, dashes and underscores in repo names", () => {
    expect(parsePin(raw({ repo: "my.repo_name-2" })).repo).toBe("my.repo_name-2");
  });
});

describe("parsePin rejects with a field-specific error", () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ["short SHA", { commit: "530398b" }, "commit"],
    ["uppercase SHA", { commit: COMMIT.toUpperCase() }, "commit"],
    ["non-hex SHA", { commit: `${"z".repeat(40)}` }, "commit"],
    ["SHA with trailing newline", { commit: `${COMMIT}\n` }, "commit"],
    ["non-string SHA", { commit: 12 }, "commit"],
    ["start below 1", { lines: { start: 0, end: 5 } }, "lines.start"],
    ["negative start", { lines: { start: -3, end: 5 } }, "lines.start"],
    ["fractional start", { lines: { start: 1.5, end: 5 } }, "lines.start"],
    ["start after end", { lines: { start: 9, end: 8 } }, "lines"],
    ["fractional end", { lines: { start: 1, end: 2.5 } }, "lines.end"],
    ["lines not an object", { lines: "1-2" }, "lines"],
    ["traversal segment", { path: "a/../b.rs" }, "path"],
    ["leading traversal", { path: "../etc/passwd" }, "path"],
    ["dot segment", { path: "a/./b.rs" }, "path"],
    ["absolute path", { path: "/etc/passwd" }, "path"],
    ["empty segment", { path: "a//b.rs" }, "path"],
    ["trailing slash", { path: "a/b/" }, "path"],
    ["empty path", { path: "" }, "path"],
    ["backslash", { path: "a\\b.rs" }, "path"],
    ["NUL byte", { path: "a\0b.rs" }, "path"],
    ["owner with a slash", { owner: "a/b" }, "owner"],
    ["owner with underscore", { owner: "a_b" }, "owner"],
    ["owner starting with a dash", { owner: "-ab" }, "owner"],
    ["owner ending with a dash", { owner: "ab-" }, "owner"],
    ["owner with a double dash", { owner: "a--b" }, "owner"],
    ["owner too long", { owner: "a".repeat(40) }, "owner"],
    ["empty owner", { owner: "" }, "owner"],
    ["repo with a space", { repo: "my repo" }, "repo"],
    ["repo dot", { repo: "." }, "repo"],
    ["repo double dot", { repo: ".." }, "repo"],
    ["repo ending in .git", { repo: "troupekit.git" }, "repo"],
    ["empty repo", { repo: "" }, "repo"],
    ["empty id", { id: "" }, "id"],
    ["empty label", { label: "" }, "label"],
    ["non-boolean primary", { primary: "yes" }, "primary"],
  ];

  for (const [name, overrides, field] of cases) {
    test(name, () => {
      expect(() => parsePin(raw(overrides))).toThrow(new RegExp(`^pin\\.${field}\\b`));
    });
  }

  test("non-object input", () => {
    for (const bad of [null, undefined, "pin", 3, []]) {
      expect(() => parsePin(bad)).toThrow(/^pin: /);
    }
  });
});

describe("isValidRange", () => {
  test("true only for 1 <= start <= end <= lineCount", () => {
    expect(isValidRange(1, 1, 1)).toBe(true);
    expect(isValidRange(180, 186, 186)).toBe(true);
    expect(isValidRange(180, 186, 185)).toBe(false);
    expect(isValidRange(0, 1, 5)).toBe(false);
    expect(isValidRange(3, 2, 5)).toBe(false);
    expect(isValidRange(1, 1, 0)).toBe(false);
  });

  test("rejects non-integers and non-finite numbers", () => {
    expect(isValidRange(1.5, 2, 5)).toBe(false);
    expect(isValidRange(1, Number.NaN, 5)).toBe(false);
    expect(isValidRange(1, 2, Number.POSITIVE_INFINITY)).toBe(false);
  });

  test("property: agrees with the stated law", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -5, max: 1000 }),
        fc.integer({ min: -5, max: 1000 }),
        fc.integer({ min: -5, max: 1000 }),
        (start, end, lineCount) =>
          isValidRange(start, end, lineCount) === (1 <= start && start <= end && end <= lineCount),
      ),
    );
  });
});

describe("properties", () => {
  const owner = fc.stringMatching(/^[A-Za-z0-9]([A-Za-z0-9]|-[A-Za-z0-9]){0,10}$/);
  const repo = fc
    .stringMatching(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,20}$/)
    .filter((r) => !r.endsWith(".git"));
  const segment = fc
    .string({ minLength: 1, maxLength: 12 })
    .filter(
      (s) => s !== "." && s !== ".." && !s.includes("/") && !s.includes("\\") && !s.includes("\0"),
    );
  const path = fc.array(segment, { minLength: 1, maxLength: 5 }).map((s) => s.join("/"));
  const range = fc
    .tuple(fc.integer({ min: 1, max: 5000 }), fc.nat(5000))
    .map(([start, extra]) => ({ start, end: start + extra }));

  test("a parsed pin always builds a URL that decodes back to its path and range", () => {
    fc.assert(
      fc.property(owner, repo, path, range, (o, r, p, lines) => {
        const pin = parsePin(raw({ owner: o, repo: r, path: p, lines, commit: COMMIT }));
        const url = pinUrl(pin);
        const prefix = `https://github.com/${o}/${r}/blob/${COMMIT}/`;
        expect(url.startsWith(prefix)).toBe(true);
        const [beforeFragment, fragment] = url.slice(prefix.length).split("#");
        const encodedPath = (beforeFragment ?? "").replace(/\?plain=1$/, "");
        expect(encodedPath.split("/").map(decodeURIComponent).join("/")).toBe(p);
        expect(fragment).toBe(
          lines.start === lines.end ? `L${lines.start}` : `L${lines.start}-L${lines.end}`,
        );
        expect(encodedPath).not.toMatch(/[?#\s]/);
      }),
    );
  });

  test("any start greater than end is rejected", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 5000 }), fc.integer({ min: 1, max: 4999 }), (a, b) => {
        fc.pre(a > b);
        expect(() => parsePin(raw({ lines: { start: a, end: b } }))).toThrow(/^pin\.lines/);
      }),
    );
  });

  test("any SHA that is not 40 lowercase hex characters is rejected", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (s) => {
        fc.pre(!/^[0-9a-f]{40}$/.test(s));
        expect(() => parsePin(raw({ commit: s }))).toThrow(/^pin\.commit/);
      }),
    );
  });
});

describe("pinUrl invariants", () => {
  test("throws on a pin that bypassed parsePin", () => {
    const pin = parsePin(raw());
    expect(() => pinUrl({ ...pin, path: "../x" })).toThrow();
    expect(() => pinUrl({ ...pin, lines: { start: 5, end: 1 } })).toThrow();
    expect(() => commitUrl({ ...pin, commit: "abc" as never })).toThrow();
  });
});

describe("review fixes", () => {
  const base = {
    id: "p",
    owner: "ChaoticQubit",
    repo: "troupekit",
    commit: "530398b55ea0a82d34f536fed7d9ca768bbbf490",
    label: "l",
    primary: false,
  };

  test("rejects a path with an unpaired surrogate", () => {
    expect(() => parsePin({ ...base, path: "src/\uD800.rs" })).toThrow("pin.path");
  });

  test("accepts the front matter [start, end] form", () => {
    expect(parsePin({ ...base, path: "a.rs", lines: [180, 186] }).lines).toEqual({
      start: 180,
      end: 186,
    });
    expect(() => parsePin({ ...base, path: "a.rs", lines: [1, 2, 3] })).toThrow("pin.lines");
  });

  test("adds plain=1 for .mdown and .mkdn line pins", () => {
    for (const path of ["docs/guide.mdown", "docs/guide.mkdn"]) {
      const url = pinUrl(parsePin({ ...base, path, lines: [1, 2] }));
      expect(url.endsWith("?plain=1#L1-L2")).toBe(true);
    }
  });
});
