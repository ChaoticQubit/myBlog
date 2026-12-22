import { describe, expect, test } from "bun:test";
import { AssertionError } from "node:assert/strict";
import type { Block, BlockId, Doc, Inline } from "@myblog/blocks/model";
import { outline } from "@myblog/blocks/outline";
import { FEATURES } from "./features";
import type { ItemData, Snapshot } from "./kinds";
import {
  MAX_ANCHOR_CHARS,
  MAX_PASSAGE_CHARS,
  MAX_PASSAGES,
  MAX_TITLE_CHARS,
  passagesOf,
} from "./passages";

const text = (value: string): Inline => ({ type: "text", text: value });
const id = (value: string) => value as BlockId;
const para = (key: string, ...content: Inline[]): Block => ({
  id: id(key),
  type: "paragraph",
  content,
});
const head = (key: string, value: string): Block => ({
  id: id(key),
  type: "heading",
  level: 2,
  content: [text(value)],
});
const doc = (...blocks: Block[]): Doc => ({ version: 1, blocks });

type Published = Extract<ItemData["article"], { state: "published" }>;

const article = (over: Partial<Published> = {}): Snapshot => ({
  kind: "article",
  id: "1",
  data: {
    state: "published",
    slug: "restart",
    previousSlugs: [],
    title: "Restarting workers",
    summary: "What a restart keeps.",
    tags: ["workers", "queues"],
    publishedOn: "2026-10-01",
    body: doc(
      para("a", text("Intro."), { type: "note", noteId: "why" }),
      head("h1", "Worker"),
      para("b", text("Same path and run identity.")),
      {
        id: id("q"),
        type: "quote",
        children: [head("h2", "Worker"), para("c", text("Quoted."))],
      },
    ),
    notes: [
      { key: "why", kind: "text", content: [text("Because.")] },
      { key: "unused", kind: "text", content: [text("Never shown.")] },
    ],
    sources: [],
    updates: [
      {
        key: "first",
        date: "2026-10-02",
        kind: "correction",
        previous: "Old claim",
        current: "New claim",
        reason: "I was wrong",
        links: [],
      },
    ],
    session: {},
    share: { noindex: true },
    projects: [],
    ...over,
  },
});

describe("passagesOf", () => {
  test("an article gives its intro, each section under the page anchor, notes and updates", () => {
    const snapshot = article();
    const body = (snapshot.data as Published).body;
    const anchors = [...outline(body).anchors.values()];
    expect(anchors).toEqual(["worker", "worker-2"]);
    const got = passagesOf(snapshot);
    expect(got.map((p) => [p.sourceType, p.anchor, p.url])).toEqual([
      ["essay", "", "/writing/restart"],
      ["essay", "worker", "/writing/restart#worker"],
      ["essay", "worker-2", "/writing/restart#worker-2"],
      ["essay", "footnote-label", "/writing/restart#footnote-label"],
      ["update", "update_first", "/writing/restart#update_first"],
    ]);
    expect(got[0]?.text).toBe("What a restart keeps.\n\nworkers, queues\n\nIntro.");
    expect(got[1]?.text).toBe("Worker\n\nSame path and run identity.");
    expect(got[3]?.text).toBe("Because.");
    expect(got[4]?.text).toBe(
      "Correction. Before: Old claim\n\nNow: New claim\n\nWhy: I was wrong",
    );
    expect(got[4]?.publishedOn).toBe("2026-10-02");
    expect(got.every((p) => p.sourceId === "restart" && p.title === "Restarting workers")).toBe(
      true,
    );
  });

  test("a withdrawn article gives none", () => {
    expect(
      passagesOf({
        kind: "article",
        id: "1",
        data: { state: "withdrawn", slug: "restart", previousSlugs: [] },
      }),
    ).toEqual([]);
  });

  test("each other kind with words gives its passage", () => {
    const one = (snapshot: Snapshot) =>
      passagesOf(snapshot).map((p) => [p.sourceType, p.sourceId, p.url, p.title, p.text]);
    expect(
      one({
        kind: "project",
        id: "7",
        data: {
          slug: "troupekit",
          title: "Troupekit",
          summary: "A toolkit.",
          status: "active",
          order: 0,
          featured: false,
          language: "TypeScript",
          topics: ["agents"],
          links: [],
        },
      }),
    ).toEqual([
      [
        "project",
        "troupekit",
        "/projects/troupekit",
        "Troupekit",
        "A toolkit.\n\nTypeScript. agents",
      ],
    ]);
    expect(
      one({
        kind: "unfinished",
        id: "2",
        data: {
          slug: "a-try",
          title: "A try",
          question: "Does it hold?",
          status: "paused",
          lastTouched: "2026-09-01",
          evidence: [],
          body: doc(para("a", text("Not yet."))),
        },
      }),
    ).toEqual([
      ["unfinished", "a-try", "/unfinished#unfinished-a-try", "A try", "Does it hold?\n\nNot yet."],
    ]);
    expect(
      one({
        kind: "resume",
        id: "3",
        data: {
          kind: "role",
          title: "Engineer",
          organization: "Acme",
          start: "2024",
          end: "2025",
          evidence: [{ label: "Launch notes", href: "https://example.com/secret-address" }],
          order: 0,
          updatedOn: "2026-10-01",
        },
      }),
    ).toEqual([
      [
        "resume",
        "resume",
        "/resume#resume-role",
        "Résumé, role",
        "Engineer, Acme, 2024 to 2025. Launch notes",
      ],
    ]);
    expect(
      one({ kind: "shelf", id: "4", data: { kind: "book", title: "Dune", order: 0 } }),
    ).toEqual([["shelf", "4", "/shelf", "Dune", "Dune. book"]]);
    expect(
      one({
        kind: "page",
        id: "privacy",
        data: { slug: "privacy", title: "Privacy", body: doc(para("a", text("No cookies."))) },
      }),
    ).toEqual([["page", "privacy", "/privacy", "Privacy", "No cookies."]]);
  });

  test("a fact keeps its window", () => {
    const [passage] = passagesOf({
      kind: "fact",
      id: "9",
      data: {
        label: "City",
        body: "Lives by the sea.",
        effectiveFrom: "2026-01-01T00:00:00.000Z",
        effectiveTo: "2027-01-01T00:00:00.000Z",
      },
    });
    expect(passage).toMatchObject({
      sourceType: "fact",
      sourceId: "9",
      url: "/",
      effectiveFrom: "2026-01-01T00:00:00.000Z",
      effectiveTo: "2027-01-01T00:00:00.000Z",
    });
  });

  test("long and many sections stay within the limits, under distinct anchors", () => {
    const long = passagesOf(
      article({
        title: "t".repeat(900),
        body: doc(head("h", "x".repeat(5_000)), para("p", text("word ".repeat(2_000)))),
        notes: [],
        updates: [],
      }),
    );
    expect(long.length).toBeGreaterThan(5);
    expect(long.every((p) => p.text.length <= MAX_PASSAGE_CHARS)).toBe(true);
    expect(long.every((p) => p.anchor.length <= MAX_ANCHOR_CHARS)).toBe(true);
    expect(long.every((p) => p.title.length === MAX_TITLE_CHARS)).toBe(true);
    expect(new Set(long.map((p) => p.anchor)).size).toBe(long.length);

    const many = Array.from({ length: MAX_PASSAGES + 20 }, (_, n) => head(`h${n}`, `Part ${n}`));
    expect(passagesOf(article({ body: doc(...many), notes: [], updates: [] })).length).toBe(
      MAX_PASSAGES,
    );
  });

  test("an unknown kind is an assertion", () => {
    const bad = { kind: "secret", id: "1", data: {} } as unknown as Snapshot;
    expect(() => passagesOf(bad)).toThrow(AssertionError);
  });

  test("the features the live query reads need no other feature", () => {
    for (const feature of [
      "writing",
      "unfinished",
      "projects",
      "shelf",
      "resume",
      "chat",
    ] as const) {
      expect([feature, FEATURES[feature].needs]).toEqual([feature, []]);
      expect("needsAny" in FEATURES[feature]).toBe(false);
    }
  });
});
