import { describe, expect, test } from "bun:test";
import type { Live } from "../diff";
import type { ItemData } from "../kinds";
import { data, item, profile, project, site } from "./sample";
import * as pages from "./views";

const open = async (...items: readonly Live[]) => {
  const found = await pages.openSite(data(site(), ...items));
  if (!found) throw new Error("the sample has no site item");
  return found;
};

const shelved = (id: string, order: number, more: Partial<ItemData["shelf"]> = {}) =>
  item("shelf", id, { kind: "book", title: id, order, ...more });

const contact = (id: string, order: number, url: string) =>
  item("contact", id, { kind: "web", label: id, url, order });

const owned = (slug: string, order: number, featured = false) => project(slug, { order, featured });

describe("home", () => {
  test("the profile's name and short bio are what it opens with", async () => {
    const shown = pages.home(await open(profile({ name: "Sam Sample", shortBio: "Builds." })));
    expect([shown.name, shown.bio]).toEqual(["Sam Sample", "Builds."]);
  });

  test("GitHub and LinkedIn handles are found by exact host, others are not guessed", async () => {
    const handles = [
      "https://gist.github.com/sam",
      "https://github.com.evil.example/sam",
      "https://github.com/sam",
      "https://www.linkedin.com/in/sam",
      "https://social.example/sam",
    ].map((url) => ({ label: "l", url }));
    expect(pages.home(await open(profile({ handles }))).links).toEqual({
      github: "https://github.com/sam",
      linkedin: "https://www.linkedin.com/in/sam",
      contact: "/contact",
    });
  });

  test("the contact link is there only when the contact page has something to show", async () => {
    expect(pages.home(await open(profile())).links).toEqual({});
    const listed = await open(profile(), contact("c", 0, "https://elsewhere.test/c"));
    expect(pages.home(listed).links).toEqual({ contact: "/contact" });
  });

  test.each([
    ["none featured keeps the first three in owner order", [], ["a", "b", "c"]],
    ["one featured fifth comes first and the next two fill", ["e"], ["e", "a", "b"]],
    ["four featured keeps the first three of them", ["b", "c", "d", "e"], ["b", "c", "d"]],
  ])("%s", async (_name, featured, expected) => {
    const projects = ["e", "d", "c", "b", "a"].map((slug) =>
      owned(slug, "abcde".indexOf(slug), (featured as string[]).includes(slug)),
    );
    const shown = pages.home(await open(...projects)).projects;
    expect(shown.map(({ slug }) => slug)).toEqual(expected);
    expect(shown.map(({ number }) => number)).toEqual([1, 2, 3]);
  });

  test("fewer than three projects are all shown", async () => {
    const shown = pages.home(await open(owned("b", 1), owned("a", 0))).projects;
    expect(shown.map(({ slug }) => slug)).toEqual(["a", "b"]);
  });
});

describe("shelf", () => {
  test("groups by kind in owner order and leaves out a kind with nothing", async () => {
    const found = await open(
      shelved("second", 1, { kind: "game" }),
      shelved("first", 0, { kind: "game" }),
      shelved("film", 2, { kind: "film" }),
    );
    const groups = pages.shelf(found)?.groups ?? [];
    expect(groups.map(({ kind, heading }) => [kind, heading])).toEqual([
      ["film", "Watching"],
      ["game", "Playing"],
    ]);
    expect(groups[1]?.entries.map(({ title }) => title)).toEqual(["first", "second"]);
  });

  test("an entry keeps an https address and loses plain http and a script", async () => {
    const found = await open(
      shelved("safe", 0, { url: "https://elsewhere.test/a" }),
      shelved("plain", 1, { url: "http://elsewhere.test/a" }),
      shelved("script", 2, { url: "javascript:alert(1)" }),
    );
    const entries = pages.shelf(found)?.groups[0]?.entries ?? [];
    expect(entries.map(({ href }) => href)).toEqual([
      "https://elsewhere.test/a",
      undefined,
      undefined,
    ]);
  });
});

describe("project and contact links", () => {
  test("a repository or demo address over plain http is not printed", async () => {
    const found = await open(
      project("tool", {
        repositoryUrl: "http://elsewhere.test/repo",
        demoUrl: "http://elsewhere.test/demo",
        links: [{ label: "Docs", url: "https://elsewhere.test/docs" }],
      }),
    );
    expect(pages.project(found, "tool")?.links).toEqual([
      { label: "Docs", href: "https://elsewhere.test/docs" },
    ]);
  });

  test("a contact link over plain http or a script is not printed", async () => {
    const found = await open(
      contact("safe", 0, "https://elsewhere.test/c"),
      contact("mail", 1, "mailto:a@example.com"),
      contact("plain", 2, "http://elsewhere.test/c"),
      contact("script", 3, "javascript:alert(1)"),
    );
    expect(pages.contact(found)?.links.map(({ label }) => label)).toEqual(["safe", "mail"]);
  });
});
