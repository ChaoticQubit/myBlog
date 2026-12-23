import { describe, expect, test } from "bun:test";
import type { Live } from "../diff";
import { FEATURE_IDS, type FeatureId, parseFeatures } from "../features";
import { releasedData } from "./released";

const item = (kind: Live["kind"], id: string, data: object) =>
  ({ kind, id, hash: "0".repeat(64), data }) as unknown as Live;

const picture = (id: string) => ({ type: "image", assetId: id });
const body = (...blocks: object[]) => ({ version: 1, blocks });

const items = (off: readonly FeatureId[]): Live[] => [
  item("site", "site", {
    features: parseFeatures(Object.fromEntries(FEATURE_IDS.map((id) => [id, !off.includes(id)]))),
  }),
  item("article", "1", {
    state: "published",
    slug: "a",
    session: { book: "A book", note: "A note" },
    projects: ["p"],
    body: body(picture("essay")),
    share: {},
  }),
  item("project", "1", { slug: "p", body: body() }),
  item("unfinished", "1", { slug: "u", project: "p", body: body() }),
  item("fact", "1", { label: "F", body: "B" }),
  item("voice", "voice", { voice: "V" }),
  item("profile", "profile", { name: "N", body: body(picture("face")) }),
  item("asset", "essay", { variants: [{ blob: "essay-bytes" }] }),
  item("asset", "face", { variants: [{ blob: "face-bytes" }] }),
];

const blobs = [
  { hash: "essay-bytes", mime: "image/png" },
  { hash: "face-bytes", mime: "image/png" },
];

const released = (off: readonly FeatureId[]) =>
  releasedData({ release: null, items: items(off), blobs });

const kinds = (off: readonly FeatureId[]) => released(off).items.map(({ kind }) => kind);

const dataOf = (off: readonly FeatureId[], kind: Live["kind"]) =>
  released(off).items.find((found) => found.kind === kind)?.data as Record<string, unknown>;

describe("what the build may read of a release", () => {
  test("never the chat's own content, which no page shows", () => {
    expect(kinds([])).not.toContain("fact");
    expect(kinds([])).not.toContain("voice");
  });

  test("nothing of a feature that is off, its pictures and their bytes included", () => {
    expect(kinds(["writing", "rss"])).not.toContain("article");
    expect(released(["writing", "rss"]).items.map(({ id }) => id)).not.toContain("essay");
    expect(released(["writing", "rss"]).blobs.map(({ hash }) => hash)).toEqual(["face-bytes"]);
    expect(kinds(["projects"])).not.toContain("project");
    expect(released([]).blobs).toEqual(blobs);
  });

  test("not the parts of a kept item that name a feature that is off", () => {
    expect(dataOf(["shelf"], "article").session).toEqual({ note: "A note" });
    expect(dataOf([], "article").session).toEqual({ book: "A book", note: "A note" });
    expect(dataOf(["projects"], "article").projects).toEqual([]);
    expect(dataOf(["projects"], "unfinished")).not.toHaveProperty("project");
    expect(dataOf([], "unfinished").project).toBe("p");
  });

  test("everything as it is before a release holds a site", () => {
    const data = { release: null, items: [], blobs: [] };
    expect(releasedData(data)).toEqual(data);
  });
});
