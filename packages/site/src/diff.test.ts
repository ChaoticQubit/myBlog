import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { blobsOf, diff, itemKey, type Live } from "./diff";
import type { Snapshot } from "./kinds";

const body = { version: 1, blocks: [] } as const;
const page = (id: string, title: string): Snapshot => ({
  kind: "page",
  id,
  data: { slug: id, title, body },
});
const live = (item: Snapshot): Live => ({ ...item, hash: "0".repeat(64) });

const word = fc.constantFrom("a", "b", "c", "d");
const item: fc.Arbitrary<Snapshot> = fc.oneof(
  fc.tuple(word, word).map(([id, title]) => page(id, title)),
  fc.tuple(word, word).map(
    ([id, label]): Snapshot => ({
      kind: "contact",
      id,
      data: { kind: "web", label, url: "https://example.com", order: 0 },
    }),
  ),
);
const items = fc.uniqueArray(item, { selector: itemKey });

describe("diff", () => {
  test("finds no change between a set and itself", () => {
    fc.assert(
      fc.property(items, (set) => {
        expect(diff(set, set.map(live))).toEqual([]);
      }),
    );
  });

  test("turns live into the working copy when every change is applied", () => {
    fc.assert(
      fc.property(items, items, (working, published) => {
        const next = new Map<string, Snapshot>(published.map((entry) => [itemKey(entry), entry]));
        for (const { after, ...change } of diff(working, published.map(live))) {
          if (after === null) next.delete(itemKey(change));
          else next.set(itemKey(change), after);
        }
        const bare = (set: Iterable<Snapshot>) =>
          [...set].map(({ kind, id, data }) => [itemKey({ kind, id }), data]).sort();
        expect(bare(next.values())).toEqual(bare(working));
      }),
    );
  });

  test("ignores the order of keys", () => {
    const reordered: Snapshot = { kind: "page", id: "x", data: { body, title: "T", slug: "x" } };
    expect(diff([reordered], [live(page("x", "T"))])).toEqual([]);
  });

  test("lists new, edited and removed items by kind, then title", () => {
    const contact: Snapshot = {
      kind: "contact",
      id: "1",
      data: { kind: "web", label: "Site", url: "https://example.com", order: 0 },
    };
    const changes = diff(
      [page("b", "Beta"), page("a", "Zed"), contact],
      [live(page("a", "Old")), live(page("c", "Gone"))],
    );
    expect(changes.map((c) => [c.kind, c.change, c.title])).toEqual([
      ["contact", "new", "Site"],
      ["page", "new", "Beta"],
      ["page", "removed", "Gone"],
      ["page", "edited", "Zed"],
    ]);
  });

  test("does not offer to remove an item that could not be read", () => {
    expect(diff([], [live(page("a", "A"))], [{ kind: "page", id: "a" }])).toEqual([]);
  });

  test("refuses a set that lists an item twice", () => {
    expect(() => diff([page("a", "A"), page("a", "B")], [])).toThrow("listed twice");
    expect(() => diff([], [live(page("a", "A")), live(page("a", "B"))])).toThrow("listed twice");
  });

  test("names every kind by words a person knows", () => {
    const named: [Snapshot["kind"], object][] = [
      ["unfinished", { title: "An idea" }],
      ["project", { title: "A project" }],
      ["shelf", { title: "A book" }],
      ["resume", { title: "A role" }],
      ["resume_pdf", { blob: "f".repeat(64) }],
      ["profile", { name: "A person" }],
      ["contact", { label: "Mail" }],
      ["fact", { label: "A fact" }],
      ["voice", { voice: "Plain" }],
      ["asset", { alt: "A chart" }],
      ["site", { name: "A site" }],
    ];
    const set = named.map(([kind, data]) => ({ kind, id: kind, data }) as unknown as Snapshot);
    expect(diff(set, []).map((change) => change.title)).toEqual([
      "An idea",
      "A project",
      "A book",
      "A role",
      "Résumé PDF",
      "Profile: A person",
      "Mail",
      "A fact",
      "Voice",
      "A chart",
      "Site settings",
    ]);
    const bare = { kind: "asset", id: "12345678-9", data: { alt: "", variants: [] } } as const;
    expect(diff([bare], [])[0]?.title).toBe("Image 12345678");
  });

  test("keeps the live title of an article that is being withdrawn", () => {
    const data = { state: "published", slug: "s", title: "The title" };
    const before = { kind: "article", id: "a", data } as unknown as Snapshot;
    const after: Snapshot = {
      kind: "article",
      id: "a",
      data: { state: "withdrawn", slug: "s", previousSlugs: [] },
    };
    expect(diff([after], [live(before)])[0]?.title).toBe("The title");
    expect(diff([after], [])[0]?.title).toBe("s");
  });
});

describe("blobsOf", () => {
  test("lists each blob of an asset or PDF once, and none for text", () => {
    const [one, two] = ["1".repeat(64), "2".repeat(64)] as const;
    const variants = [two, one, two].map((blob, width) => ({ width, height: 1, blob }));
    expect(blobsOf({ kind: "asset", id: "a", data: { alt: "", variants } })).toEqual([one, two]);
    expect(blobsOf({ kind: "resume_pdf", id: "resume_pdf", data: { blob: one } })).toEqual([one]);
    expect(blobsOf(page("a", "A"))).toEqual([]);
  });
});
