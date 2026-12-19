import { describe, expect, test } from "bun:test";
import type { Profile } from "@myblog/content/about";
import type { ContentSet, Essay } from "@myblog/content/load";
import type { PublicProject } from "./data";
import { buildHome, essaysForHome, homeProjects } from "./home";

const EMPTY_PROFILE: Profile = {
  handles: [],
  body: "",
  unknownKeys: [],
  origin: "content",
};

function essay(slug: string, date: string | undefined, extra: Record<string, unknown> = {}): Essay {
  return {
    front: {
      slug,
      title: `Title ${slug}`,
      summary: `Summary ${slug}`,
      tags: [],
      projects: [],
      ...(date === undefined ? {} : { date: `${date}T00:00:00.000Z` }),
      ...extra,
    },
    body: "",
    file: `${slug}.md`,
  } as unknown as Essay;
}

function set(published: Essay[]): ContentSet {
  return { published, withdrawn: [], redirects: new Map(), warnings: [], origin: "content" };
}

describe("buildHome", () => {
  test("an empty profile gives the site name, no bio and no links", () => {
    const home = buildHome(EMPTY_PROFILE, false);
    expect(home.name).toBe("armansinghal.com");
    expect(home.bio).toBe("");
    expect(home.links).toEqual({});
  });

  test("the profile name and short bio are used", () => {
    const home = buildHome({ ...EMPTY_PROFILE, name: "Pat", shortBio: "Hello." }, false);
    expect(home.name).toBe("Pat");
    expect(home.bio).toBe("Hello.");
  });

  test("github and linkedin handles become links by host, others are not guessed", () => {
    const home = buildHome(
      {
        ...EMPTY_PROFILE,
        handles: [
          { label: "Code", url: "https://github.com/someone" },
          { label: "Work", url: "https://www.linkedin.com/in/someone" },
          { label: "Other", url: "https://github.com.evil.example/x" },
        ],
      },
      false,
    );
    expect(home.links).toEqual({
      github: "https://github.com/someone",
      linkedin: "https://www.linkedin.com/in/someone",
    });
  });

  test("the contact link is present only when contact has content", () => {
    expect(buildHome(EMPTY_PROFILE, true).links).toEqual({ contact: "/contact" });
    expect(buildHome(EMPTY_PROFILE, false).links).toEqual({});
  });
});

describe("essaysForHome", () => {
  test("maps front matter and drops essays without a date", () => {
    const essays = essaysForHome(
      set([
        essay("a", "2026-12-12", { tags: ["Notes", "x"], projects: ["troupekit"] }),
        essay("b", undefined),
      ]),
    );
    expect(essays).toEqual([
      {
        slug: "a",
        title: "Title a",
        summary: "Summary a",
        date: "2026-12-12",
        tag: "Notes",
        projectSlug: "troupekit",
      },
    ]);
  });

  test("an empty set gives no essays", () => {
    expect(essaysForHome(set([]))).toEqual([]);
  });
});

function project(slug: string, featured = false): PublicProject {
  return {
    slug,
    title: slug,
    summary: null,
    description: null,
    status: "active",
    position: 0,
    featured,
    demoUrl: null,
    repositoryUrl: null,
    language: null,
    topics: [],
    links: [],
  };
}

const slugsOf = (list: readonly PublicProject[]) => list.map((p) => p.slug);

describe("homeProjects", () => {
  const owner = ["a", "b", "c", "d", "e", "f"];

  test("none featured keeps the first three in owner order", () => {
    expect(slugsOf(homeProjects(owner.map((s) => project(s))))).toEqual(["a", "b", "c"]);
  });

  test("one featured at position 5 comes first and the next two fill", () => {
    const list = owner.map((s) => project(s, s === "e"));
    expect(slugsOf(homeProjects(list))).toEqual(["e", "a", "b"]);
  });

  test("four featured: the first three featured, in owner order", () => {
    const list = owner.map((s) => project(s, ["b", "c", "e", "f"].includes(s)));
    expect(slugsOf(homeProjects(list))).toEqual(["b", "c", "e"]);
  });

  test("fewer than three public projects returns them all", () => {
    expect(slugsOf(homeProjects([project("a"), project("b", true)]))).toEqual(["b", "a"]);
    expect(homeProjects([])).toEqual([]);
  });

  test("does not change the list it is given", () => {
    const list = owner.map((s) => project(s, s === "e"));
    homeProjects(list);
    expect(slugsOf(list)).toEqual(owner);
  });
});
