import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Change, Live } from "./diff";
import { stateAfter } from "./live";
import { single } from "./release";
import { encodeSite, loadSite, SiteDataError } from "./site-data";

const shelf = (id: string, title: string) =>
  ({ kind: "shelf", id, data: { kind: "book", title, order: 0 } }) as const;
const live = (id: string, title: string): Live => ({ ...shelf(id, title), hash: id.repeat(64) });
const change = (id: string, before: Live | null, after: Change["after"]): Change => ({
  kind: "shelf",
  id,
  title: id,
  change: before === null ? "new" : after === null ? "removed" : "edited",
  before,
  after,
});

describe("stateAfter", () => {
  const current = [live("a", "A"), live("b", "B")];

  test("applies the picked changes to live and leaves the rest", () => {
    const next = stateAfter(current, [
      change("a", current[0] as Live, shelf("a", "A2")),
      change("b", current[1] as Live, null),
      change("c", null, shelf("c", "C")),
    ]);
    expect(next.map((item) => item.data)).toEqual([shelf("a", "A2").data, shelf("c", "C").data]);
    expect(current.map((item) => item.id)).toEqual(["a", "b"]);
  });

  test("throws on a pick that cannot exist", () => {
    const edit = change("a", current[0] as Live, shelf("a", "A2"));
    expect(() => stateAfter(current, [edit, edit])).toThrow("picked twice");
    expect(() => stateAfter(current, [change("c", null, null)])).toThrow("changes nothing");
    expect(() => stateAfter(current, [change("c", null, shelf("d", "D"))])).toThrow("another item");
  });
});

describe("single", () => {
  test("returns the one row a statement gives, and throws on any other number", () => {
    expect(single(["a"])).toBe("a");
    expect(() => single([])).toThrow("exactly one row");
    expect(() => single(["a", "b"])).toThrow("exactly one row");
  });
});

describe("loadSite", () => {
  const folder = mkdtempSync(join(tmpdir(), "site-data-"));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  const file = (name: string, text: string) => {
    const path = join(folder, name);
    writeFileSync(path, text);
    return path;
  };
  const items = [live("b", "B"), live("a", "A")];
  const sound = encodeSite({ release: "7", items, blobs: [] });

  test("reads back what was encoded, in one order whatever order it came in", () => {
    expect(encodeSite({ release: "7", items: [...items].reverse(), blobs: [] })).toBe(sound);
    expect(loadSite(file("ok.json", sound))).toEqual({
      release: "7",
      items: [live("a", "A"), live("b", "B")],
      blobs: [],
    });
  });

  const refused: [name: string, text: string, reason: string][] = [
    ["cut short", sound.slice(0, sound.length - 20), "not complete JSON"],
    ["edited by hand", sound.replace('"title":"A"', '"title":"Z"'), "changed after it was written"],
    ["not a data file", "[]", "not a site data file"],
    [
      "without a release id",
      encodeSite({ release: 7 as unknown as string, items, blobs: [] }),
      "lacks its release",
    ],
    [
      "holding an item that does not parse",
      encodeSite({ release: "7", items: [live("a", "")], blobs: [] }),
      "does not parse",
    ],
    [
      "missing the file an item lists",
      encodeSite({
        release: "7",
        items: [
          { kind: "resume_pdf", id: "resume_pdf", data: { blob: "0".repeat(64) }, hash: "x" },
        ],
        blobs: [],
      }),
      "does not list",
    ],
  ];

  test.each(refused)("refuses a file that is %s", (name, text, reason) => {
    const path = file(`${name}.json`, text);
    expect(() => loadSite(path)).toThrow(SiteDataError);
    expect(() => loadSite(path)).toThrow(reason);
    expect(() => loadSite(path)).toThrow(path);
  });

  test("refuses a missing file", () => {
    const path = join(folder, "absent.json");
    expect(() => loadSite(path)).toThrow(SiteDataError);
    expect(() => loadSite(path)).toThrow("Cannot read");
  });

  test("throws when it is given no path", () => {
    expect(() => loadSite("")).toThrow("path");
  });
});
