import { describe, expect, test } from "bun:test";
import { DEFAULT_FEATURES } from "@myblog/site/features";
import { menuFor, readFrameState, SECTIONS } from "./sections.ts";

type Open = Parameters<typeof readFrameState>[0];
const answering = (rows: unknown[]) => (() => ({ sql: async () => rows })) as unknown as Open;
const offLabels = (features: Parameters<typeof menuFor>[0]) =>
  menuFor(features).flatMap((group) => group.items.filter((i) => i.off).map((i) => i.label));

describe("menuFor", () => {
  test("lists the start page and every section once, grouped as Content and Site", () => {
    const menu = menuFor(null);
    expect(menu.map((group) => group.label)).toEqual([undefined, "Content", "Site"]);
    const hrefs = menu.flatMap((group) => group.items.map((item) => item.href));
    expect([...hrefs].sort()).toEqual(["/", ...SECTIONS.map((s) => `/${s.slug}`)].sort());
  });

  test("lists only what the design has, so Health is reached from the overview", () => {
    const hrefs = menuFor(null).flatMap((group) => group.items.map((item) => item.href));
    expect(hrefs).not.toContain("/health");
  });

  test("marks the sections whose feature is off", () => {
    expect(offLabels(DEFAULT_FEATURES)).toEqual([]);
    expect(offLabels({ ...DEFAULT_FEATURES, shelf: false })).toEqual(["Shelf"]);
  });

  test("leaves the two unfinished screens out while their feature is off", () => {
    const hrefs = (features: Parameters<typeof menuFor>[0]) =>
      menuFor(features).flatMap((group) => group.items.map((item) => item.href));
    expect(hrefs(DEFAULT_FEATURES)).not.toContain("/unfinished");
    expect(hrefs(DEFAULT_FEATURES)).not.toContain("/persona");
    const on = { ...DEFAULT_FEATURES, unfinished: true, chat: true };
    expect(hrefs(on)).toEqual(expect.arrayContaining(["/unfinished", "/persona"]));
    expect(hrefs(null)).toEqual(hrefs(on));
    expect(hrefs({ ...DEFAULT_FEATURES, shelf: false })).toContain("/shelf");
  });

  test("marks nothing when the settings are unknown", () => {
    expect(offLabels(null)).toEqual([]);
  });
});

describe("readFrameState", () => {
  test("reads the stored features, and a site with none stored gets the defaults", async () => {
    const stored = await readFrameState(answering([{ value: { shelf: true } }]));
    expect(stored.database).toBe("up");
    expect(stored.features?.shelf).toBe(true);
    expect(stored.features?.writing).toBe(false);
    expect((await readFrameState(answering([]))).features).toEqual(DEFAULT_FEATURES);
  });

  test("a broken stored value keeps the database up and the features unknown", async () => {
    const state = await readFrameState(answering([{ value: "on" }]));
    expect(state).toEqual({ database: "up", features: null });
  });

  test("a failing or hanging query is a database that does not answer", async () => {
    const down = { database: "down" as const, features: null };
    const failing = (() => {
      throw new Error("connect ECONNREFUSED secret-host:5432");
    }) as unknown as Open;
    const hanging = (() => ({ sql: () => new Promise(() => {}) })) as unknown as Open;
    expect(await readFrameState(failing)).toEqual(down);
    expect(await readFrameState(hanging, 20)).toEqual(down);
  });
});
