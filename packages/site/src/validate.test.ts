import { describe, expect, test } from "bun:test";
import type { Live } from "./diff";
import { DEFAULT_FEATURES, type Features } from "./features";
import type { ArticleData, Snapshot } from "./kinds";
import { DEFAULT_SITE_DESIGN, DEFAULT_SITE_IDENTITY } from "./settings";
import { validateRelease } from "./validate";

type Published = Extract<ArticleData, { state: "published" }>;

const body = { version: 1, blocks: [] } as const;
const bodyWith = (assetId: string) =>
  ({
    version: 1,
    blocks: [{ id: "i", type: "image", assetId, alt: "", size: "text" }],
  }) as unknown as Published["body"];

const article = (id: string, over: Partial<Published> = {}): Snapshot<"article"> => ({
  kind: "article",
  id,
  data: {
    state: "published",
    slug: id,
    previousSlugs: [],
    title: `Article ${id}`,
    summary: "Summary",
    tags: [],
    publishedOn: "2026-01-01",
    body,
    notes: [],
    sources: [],
    updates: [],
    session: {},
    share: { noindex: false },
    projects: [],
    ...over,
  },
});
const withdrawn: Snapshot = {
  kind: "article",
  id: "gone",
  data: { state: "withdrawn", slug: "gone", previousSlugs: [] },
};
const site = (features: Partial<Features> = {}, id = "site"): Snapshot => ({
  kind: "site",
  id,
  data: {
    ...DEFAULT_SITE_IDENTITY,
    ...DEFAULT_SITE_DESIGN,
    features: { ...DEFAULT_FEATURES, ...features },
  },
});
const profile = (id = "profile"): Snapshot => ({
  kind: "profile",
  id,
  data: { name: "A person", handles: [], body },
});
const project: Snapshot = {
  kind: "project",
  id: "1",
  data: {
    slug: "tool",
    title: "Tool",
    status: "active",
    order: 0,
    featured: false,
    topics: [],
    links: [],
  },
};
const unfinished = (slug: string | undefined): Snapshot => ({
  kind: "unfinished",
  id: "u",
  data: {
    slug: "idea",
    title: "Idea",
    question: "Why?",
    status: "exploring",
    lastTouched: "2026-01-01",
    evidence: [],
    body,
    ...(slug === undefined ? {} : { project: slug }),
  },
});
const asset: Snapshot = { kind: "asset", id: "img", data: { alt: "", variants: [] } };
const live = (item: Snapshot): Live => ({ ...item, hash: "0".repeat(64) });

const found = (items: Snapshot[], published: Snapshot[] = []) =>
  validateRelease([site(), profile(), ...items], published.map(live)).map(
    (p) => `${p.kind}/${p.id} ${p.path}: ${p.reason}`,
  );

describe("validateRelease", () => {
  test("accepts a fresh site that holds only a profile", () => {
    expect(found([])).toEqual([]);
  });

  test("needs an article's projects to be live", () => {
    expect(found([article("a", { projects: ["tool"] }), project])).toEqual([]);
    expect(found([article("a", { projects: ["tool"] })])).toEqual([
      'article/a projects: links project "tool", which is not live. Publish the project or unlink it.',
    ]);
  });

  test("needs every image and sharing image to be an asset", () => {
    const uses = article("a", { body: bodyWith("img"), share: { noindex: false, imageId: "img" } });
    const pageUses: Snapshot = {
      kind: "page",
      id: "privacy",
      data: { slug: "privacy", title: "Privacy", body: bodyWith("img") },
    };
    const aboutUses: Snapshot = {
      kind: "unfinished",
      id: "u",
      data: {
        ...(unfinished(undefined).data as Snapshot<"unfinished">["data"]),
        body: bodyWith("img"),
      },
    };
    expect(found([uses, pageUses, aboutUses, asset])).toEqual([]);
    const problems = found([uses, pageUses, aboutUses]);
    expect(problems.map((line) => line.split(":")[0])).toEqual([
      "article/a body",
      "article/a share.imageId",
      "page/privacy body",
      "unfinished/u body",
    ]);
    expect(problems[0]).toContain("uses image img, which is not in this release");
    const about: Snapshot = {
      kind: "profile",
      id: "profile",
      data: { name: "A person", handles: [], body: bodyWith("img") },
    };
    expect(validateRelease([site(), about], [])).toHaveLength(1);
  });

  test("needs an unfinished note to point at a live project", () => {
    expect(found([unfinished("tool"), project])).toEqual([]);
    expect(found([unfinished(undefined)])).toEqual([]);
    expect(found([unfinished("tool")])).toEqual([
      'unfinished/u project: points at project "tool", which is not live. Publish it or clear it.',
    ]);
  });

  test("lets no two articles claim a slug or a previous slug", () => {
    const first = article("a", { previousSlugs: ["old"] });
    expect(found([first, article("b")])).toEqual([]);
    for (const [over, path] of [
      [{ slug: "a" }, "slug"],
      [{ slug: "old" }, "slug"],
      [{ previousSlugs: ["a"] }, "previousSlugs"],
      [{ previousSlugs: ["old"] }, "previousSlugs"],
    ] as const) {
      const [line] = found([article("b", over), first]);
      expect(line).toStartWith(`article/b ${path}: claims`);
      expect(line).toContain('as "Article a" does');
    }
  });

  test("lets no two projects or unfinished notes share a slug", () => {
    const note = unfinished(undefined);
    for (const [item, slug] of [
      [project, "tool"],
      [note, "idea"],
    ] as const) {
      const twin = { ...item, id: "z" } as Snapshot;
      const [line, ...rest] = found([twin, item]);
      expect(line).toStartWith(`${item.kind}/z slug: claims "${slug}"`);
      expect(rest).toEqual([]);
    }
    expect(found([project, article("tool"), article("idea"), note])).toEqual([]);
  });

  test("allows 50 sources, notes and updates and no more", () => {
    for (const field of ["sources", "notes", "updates"] as const) {
      const many = (count: number) =>
        article("a", { [field]: Array.from({ length: count }, () => ({})) as never });
      expect(found([many(50)])).toEqual([]);
      expect(found([many(51)])).toEqual([
        `article/a ${field}: has more than 50 ${field}. Remove some.`,
      ]);
    }
  });

  test("withdraws only an article that is or was live", () => {
    expect(found([withdrawn], [article("gone")])).toEqual([]);
    expect(found([withdrawn], [withdrawn])).toEqual([]);
    expect(found([withdrawn], [article("other")])).toEqual([
      "article/gone state: was never live, so it cannot be withdrawn. Set it back to draft.",
    ]);
  });

  test("needs exactly one site and one profile", () => {
    expect(validateRelease([site(), profile()], [])).toEqual([]);
    expect(validateRelease([], []).map((p) => [p.kind, p.reason])).toEqual([
      ["site", "is missing. Fill in Site settings and publish it."],
      ["profile", "is missing. Fill in Profile and publish it."],
    ]);
    const two = validateRelease([site(), site({}, "s2"), profile(), profile("p2")], []);
    expect(two.map((p) => [p.kind, p.id])).toEqual([
      ["site", "s2"],
      ["profile", "p2"],
    ]);
  });

  test("turns no feature on without the feature it needs", () => {
    const check = (features: Partial<Features>) =>
      validateRelease([site(features), profile()], []).map((p) => p.reason);
    expect(check({ contact: true, contact_form: true })).toEqual([]);
    expect(check({ contact: false, contact_form: true })).toEqual([
      '"Contact form" is on but needs "Contact". Turn that on, or turn "Contact form" off.',
    ]);
    expect(check({ writing: false, rss: true })).toHaveLength(1);
    expect(check({ comments: true, writing: false, rss: false, projects: true })).toEqual([]);
    expect(check({ comments: true, writing: false, rss: false, projects: false })).toEqual([
      '"Comments" is on but needs "Writing" or "Projects". Turn one on, or turn "Comments" off.',
    ]);
  });
});
