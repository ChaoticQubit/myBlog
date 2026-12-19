import { describe, expect, test } from "bun:test";
import { FootnoteError, footnoteIdsOf, NOTE_KINDS, parseNotes, resolveNotes } from "./footnotes";
import { parseFrontMatter } from "./frontmatter";
import { parsePin } from "./pin";
import { renderEssay } from "./render";

const SHA = "530398b55ea0a82d34f536fed7d9ca768bbbf490";

const PIN = parsePin({
  id: "restart-worker",
  primary: true,
  owner: "ChaoticQubit",
  repo: "troupekit",
  commit: SHA,
  path: "crates/troupekit/examples/kill_resume.rs",
  lines: [180, 186],
  label: "Stop the first worker",
});

const SOURCE = { id: "restart", kind: "source", source: "restart-worker" };
const COMPARE = {
  id: "layouts",
  kind: "compare",
  title: "One diagram, two layouts",
  explanation: "Print drops the sidebar and keeps the numbers.",
  outputs: [
    { label: "Browser", caption: "Wide layout", text: "A -> B" },
    { label: "Print", caption: "Narrow layout", text: "A\n|\nB" },
  ],
};

function fieldOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof FootnoteError) return error.field;
    throw error;
  }
  throw new Error("expected a FootnoteError");
}

describe("the registry of note kinds", () => {
  test("allows exactly source and compare", () => {
    expect([...NOTE_KINDS]).toEqual(["source", "compare"]);
  });

  test("rejects a kind that is not registered, so no uploaded code can run", () => {
    expect(fieldOf(() => parseNotes([{ id: "x", kind: "script", src: "a.js" }], []))).toBe(
      "notes[0].kind",
    );
  });

  test("parses a source and a compare block", () => {
    const notes = parseNotes([SOURCE, COMPARE], []);
    expect(notes.map((note) => note.kind)).toEqual(["source", "compare"]);
  });

  test("lists unknown keys instead of dropping them", () => {
    const unknown: string[] = [];
    parseNotes([{ ...SOURCE, onclick: "x" }], unknown);
    expect(unknown).toEqual(["notes.onclick"]);
  });

  test("is empty when the essay has no notes key", () => {
    expect(parseNotes(undefined, [])).toEqual([]);
  });
});

describe("note validation", () => {
  test("rejects a duplicate note id", () => {
    expect(fieldOf(() => parseNotes([SOURCE, SOURCE], []))).toBe("notes");
  });

  test("rejects an id that cannot be a footnote label", () => {
    expect(fieldOf(() => parseNotes([{ ...SOURCE, id: "Bad Id" }], []))).toBe("notes[0].id");
  });

  test("rejects a compare block without exactly two outputs", () => {
    const one = { ...COMPARE, outputs: [COMPARE.outputs[0]] };
    expect(fieldOf(() => parseNotes([one], []))).toBe("notes[0].outputs");
  });

  test("rejects a source block without a source id", () => {
    expect(fieldOf(() => parseNotes([{ id: "restart", kind: "source" }], []))).toBe(
      "notes[0].source",
    );
  });

  test("rejects a list that is too long and a note that is not an object", () => {
    expect(fieldOf(() => parseNotes("nope", []))).toBe("notes");
    expect(fieldOf(() => parseNotes(["nope"], []))).toBe("notes[0]");
    const many = Array.from({ length: 51 }, (_, index) => ({ ...SOURCE, id: `n${index}` }));
    expect(fieldOf(() => parseNotes(many, []))).toBe("notes");
  });
});

describe("front matter carries the notes", () => {
  const base = (extra: string) => `---
title: "T"
slug: t
summary: "S"
status: draft
session:
  sources:
    - id: restart-worker
      primary: true
      repository: ChaoticQubit/troupekit
      commit: "${SHA}"
      path: a.rs
      label: "L"
${extra}
---
Body.[^restart]

[^restart]: Fallback.
`;

  test("keeps a source note that points at a session source", () => {
    const { front } = parseFrontMatter(
      base("notes:\n  - id: restart\n    kind: source\n    source: restart-worker"),
    );
    expect(front.notes).toHaveLength(1);
    expect(front.unknownKeys).toEqual([]);
  });

  test("an essay with no notes key has an empty list", () => {
    expect(parseFrontMatter(base("")).front.notes).toEqual([]);
  });

  test("a source note whose source id is not pinned fails at the notes field", () => {
    expect(() =>
      parseFrontMatter(base("notes:\n  - id: restart\n    kind: source\n    source: elsewhere")),
    ).toThrow(/notes\[0\]\.source/);
  });
});

describe("resolving notes against the rendered footnotes", () => {
  const MARKDOWN =
    "One.[^restart] Two.[^layouts]\n\n[^restart]: Fallback one.\n[^layouts]: Fallback two.\n";

  async function ids(markdown: string): Promise<string[]> {
    return footnoteIdsOf((await renderEssay(markdown)).html);
  }

  test("reads the footnote ids in reference order from the rendered html", async () => {
    expect(await ids(MARKDOWN)).toEqual(["restart", "layouts"]);
    expect(await ids("No notes here.")).toEqual([]);
  });

  test("pairs each block with its footnote number and resolves the pinned source", async () => {
    const resolved = resolveNotes(parseNotes([COMPARE, SOURCE], []), await ids(MARKDOWN), [PIN]);
    expect(resolved.map((note) => [note.id, note.number])).toEqual([
      ["restart", 1],
      ["layouts", 2],
    ]);
    const source = resolved[0];
    expect(source?.kind).toBe("source");
    if (source?.kind === "source") {
      expect(source.pinHref).toContain(`/blob/${SHA}/`);
      expect(source.lines).toBe("180-186");
      expect(source.shortSha).toBe(SHA.slice(0, 7));
    }
  });

  test("a note with no matching footnote is a missing target", async () => {
    const run = async () =>
      resolveNotes(parseNotes([SOURCE], []), await ids("Plain.[^other]\n\n[^other]: X.\n"), [PIN]);
    await expect(run()).rejects.toThrow(/restart/);
  });

  test("a source id that is not pinned is a missing target", async () => {
    const note = { ...SOURCE, source: "gone" };
    const run = async () => resolveNotes(parseNotes([note], []), await ids(MARKDOWN), [PIN]);
    await expect(run()).rejects.toThrow(/gone/);
  });
});
