import { describe, expect, test } from "bun:test";
import type { Live } from "../diff";
import { pageAt } from "./route";
import {
  ALL_ON,
  article,
  data,
  doc,
  item,
  para,
  profile,
  project,
  site,
  text,
  unfinished,
} from "./sample";
import * as pages from "./views";

const open = async (...items: Live[]) => {
  const found = await pages.openSite(data(...items));
  if (!found) throw new Error("the sample has no site item");
  return found;
};

const full = () =>
  open(
    site(),
    profile(),
    article("first-essay", { tags: ["Craft"], publishedOn: "2026-03-04" }),
    project("a-tool"),
    unfinished("half-a-thought"),
    item("page", "privacy", {
      slug: "privacy",
      title: "Privacy",
      body: doc(para("p1", text("We keep nothing."))),
    }),
  );

describe("pageAt", () => {
  test("every live page address resolves to its own page", async () => {
    const found = await full();
    const addresses = [...found.index.live].filter((path) => !/\.[a-z]+$/.test(path));
    expect(addresses.length).toBeGreaterThan(8);
    const lost = addresses.filter((path) => pageAt(found, path).name === "notFound");
    expect(lost).toEqual([]);
  });

  test("names the page and builds its data", async () => {
    const found = await full();
    expect(pageAt(found, "/").name).toBe("home");
    expect(pageAt(found, "/writing/first-essay")).toEqual({
      name: "article",
      data: pages.article(found, "first-essay") as never,
    });
    expect(pageAt(found, "/writing/by/topic/craft/year/2026").name).toBe("articles");
    expect(pageAt(found, "/projects/a-tool").name).toBe("project");
  });

  test("an address with nothing behind it is the not-found page", async () => {
    const found = await full();
    for (const path of [
      "/writing/no-such",
      "/nope",
      "/writing/by/topic/none",
      "/writing/by/bad",
      "/projects/a-tool/more",
      "/about/more",
      "//writing",
      "/constructor",
      "/__proto__",
    ]) {
      expect([path, pageAt(found, path).name]).toEqual([path, "notFound"]);
    }
  });

  test("a feature that is off has no page", async () => {
    const found = await open(site({ ...ALL_ON, shelf: false, writing: false }), profile());
    expect(pageAt(found, "/shelf").name).toBe("notFound");
    expect(pageAt(found, "/writing").name).toBe("notFound");
  });
});
