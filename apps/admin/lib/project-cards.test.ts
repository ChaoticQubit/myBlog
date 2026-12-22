import { describe, expect, test } from "bun:test";
import { PROJECT_STATUSES } from "@myblog/site/kinds";
import {
  type ProjectCard,
  ProjectsScreen,
  STATE_TAGS,
  STATUS_CHOICES,
  settled,
  swapped,
} from "@myblog/ui/admin/ProjectScreens";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  blockedReason,
  parseDetails,
  parseMove,
  parseShow,
  renumbered,
  syncFailure,
  syncSummary,
  testGithubBase,
} from "./project-cards.ts";

const details = {
  id: "7",
  slug: "trail-map",
  title: "",
  summary: "",
  description: "",
  status: "active",
  featured: false,
  demoUrl: "",
  links: [],
};

const card = (over: Partial<ProjectCard> = {}): ProjectCard => {
  const { id: _id, ...held } = details;
  return {
    id: "7",
    name: "trail-map",
    summary: "Offline hiking maps in the browser.",
    language: "TypeScript",
    shown: true,
    blocked: null,
    state: "live",
    problems: [],
    repoName: "trail-map",
    repoSummary: "Offline hiking maps in the browser.",
    details: held,
    version: "v1",
    ...over,
  };
};

const render = (cards: ProjectCard[], login = "sample-person") =>
  renderToStaticMarkup(createElement(ProjectsScreen, { cards, login }));

describe("what keeps a project from visitors", () => {
  test("names withdrawn, private and gone, and passes a public or unlinked project", () => {
    expect(blockedReason({ withdrawn: false, visibility: "public" })).toBeNull();
    expect(blockedReason({ withdrawn: false, visibility: null })).toBeNull();
    expect(blockedReason({ withdrawn: false, visibility: "private" })).toBe("private");
    expect(blockedReason({ withdrawn: false, visibility: "unknown" })).toBe("gone");
    expect(blockedReason({ withdrawn: true, visibility: "public" })).toBe("withdrawn");
  });
});

describe("new positions", () => {
  const rows = (...positions: number[]) =>
    positions.map((position, at) => ({ id: String(at + 1), position }));

  const reordered = <T>(list: T[], ...order: number[]) => order.map((at) => list[at] as T);

  test("changes only the two that swap when the order has no gaps", () => {
    expect(renumbered(reordered(rows(1, 2, 3, 4), 0, 2, 1, 3))).toEqual([
      { id: "3", position: 2 },
      { id: "2", position: 3 },
    ]);
  });

  test("keeps a zero based order zero based", () => {
    expect(renumbered(reordered(rows(0, 1, 2), 1, 0, 2))).toEqual([
      { id: "2", position: 0 },
      { id: "1", position: 1 },
    ]);
  });

  test("closes gaps and ties while leaving as many as it can", () => {
    expect(renumbered(rows(1, 2, 2, 9))).toEqual([
      { id: "3", position: 3 },
      { id: "4", position: 4 },
    ]);
  });

  test("refuses more projects than there are positions", () => {
    expect(() => renumbered(rows(...Array(10_001).fill(0)))).toThrow(
      "more projects than positions",
    );
  });

  test("never goes below zero or past the bound", () => {
    expect(renumbered(rows(9999, 9999)).map((row) => row.position)).toEqual([9998]);
    expect(renumbered(rows(0, 0)).map((row) => row.position)).toEqual([1]);
  });
});

describe("the requests", () => {
  test("a switch and a move are exact", () => {
    expect(parseShow({ id: "7", shown: true })).toEqual({
      ok: true,
      data: { id: "7", shown: true },
    });
    expect(parseShow({ id: "7", shown: "on" }).ok).toBe(false);
    expect(parseShow({ id: "x", shown: true }).ok).toBe(false);
    expect(parseShow(null).ok).toBe(false);
    expect(parseMove({ id: "7", by: -1 }).ok).toBe(true);
    for (const by of [0, 2, "1", undefined]) expect(parseMove({ id: "7", by }).ok).toBe(false);
  });

  test("details are cleaned, and empty ones are stored as nothing", () => {
    const parsed = parseDetails({
      ...details,
      title: "  Trail\u0000 map  ",
      description: "One\r\nTwo",
      links: [
        { label: " Docs ", url: " https://example.com/docs " },
        { label: "", url: "" },
      ],
    });
    expect(parsed).toEqual({
      ok: true,
      data: {
        id: "7",
        slug: "trail-map",
        title: "Trail map",
        summary: null,
        description: "One\nTwo",
        status: "active",
        featured: false,
        demoUrl: null,
        links: [{ label: "Docs", url: "https://example.com/docs" }],
      },
    });
  });

  const refused = (over: object) => {
    const parsed = parseDetails({ ...details, ...over });
    return parsed.ok ? [] : parsed.problems.map((problem) => problem.path);
  };

  test("each wrong field is named", () => {
    expect(refused({ slug: "../x" })).toEqual(["slug"]);
    expect(refused({ slug: "feed" })).toEqual(["slug"]);
    expect(refused({ slug: "a".repeat(81) })).toEqual(["slug"]);
    expect(refused({ title: "a".repeat(121) })).toEqual(["title"]);
    expect(refused({ summary: "a".repeat(501) })).toEqual(["summary"]);
    expect(refused({ description: "bad\u0007bell" })).toEqual(["description"]);
    expect(refused({ status: "done" })).toEqual(["status"]);
    expect(refused({ featured: "on" })).toEqual(["featured"]);
    expect(refused({ demoUrl: "http://example.com" })).toEqual(["demoUrl"]);
    expect(refused({ demoUrl: "https://user:pass@example.com" })).toEqual(["demoUrl"]);
    expect(refused({ demoUrl: "javascript:alert(1)" })).toEqual(["demoUrl"]);
    expect(refused({ links: [{ label: "", url: "https://example.com" }] })).toEqual([
      "links.0.label",
    ]);
    expect(refused({ links: [{ label: "Docs", url: "/inside" }] })).toEqual(["links.0.url"]);
    expect(refused({ links: "none" })).toEqual(["links"]);
  });

  test("a missing or unknown field is refused", () => {
    const { slug: _slug, ...partial } = details;
    expect(parseDetails(partial).ok).toBe(false);
    expect(parseDetails({ ...details, hidden: false }).ok).toBe(false);
  });
});

describe("the test GitHub address", () => {
  const base = (url: string, allow = "1") =>
    testGithubBase({ ADMIN_GITHUB_API_BASE: url, ADMIN_DEPLOY_ALLOW_LOOPBACK: allow });

  test("is honoured only for plain http on loopback while the flag is set", () => {
    expect(base("http://127.0.0.1:4197/x")).toBe("http://127.0.0.1:4197");
    expect(base("http://localhost:4197")).toBe("http://localhost:4197");
    expect(base("http://127.0.0.1:4197", "")).toBeUndefined();
    expect(base("https://127.0.0.1:4197")).toBeUndefined();
    expect(base("http://github.example")).toBeUndefined();
    expect(base("http://127.0.0.1.evil.example")).toBeUndefined();
    expect(base("not an address")).toBeUndefined();
    expect(testGithubBase({})).toBeUndefined();
  });
});

describe("what a sync says", () => {
  test("counts what changed", () => {
    const done = { fetched: 5, created: 2, missing: 1, skipped: 0 };
    expect(syncSummary(done)).toBe(
      "Checked 5 repositories: 2 new and switched off, 1 no longer public.",
    );
    expect(syncSummary({ fetched: 1, created: 0, missing: 0, skipped: 3 })).toBe(
      "Checked 1 repository: nothing new, 3 could not be read.",
    );
  });

  test("turns every failure into what to do, without repeating it", () => {
    const secret = "https://token@10.0.0.1:5432/postgres";
    const cases: [string, RegExp][] = [
      ["GitHub rate limit reached", /Wait an hour/],
      ["GitHub answered 404", /Check the name/],
      ["GitHub answered 502", /Try again in a few minutes/],
      [`GitHub request failed: ${secret}`, /Check your connection/],
      ["GitHub listed no usable public repositories (0 skipped); x", /no public repositories/],
      ["a newer sync completed while this listing was being fetched", /Another sync/],
      [`connect ECONNREFUSED ${secret}`, /nothing was changed/i],
    ];
    for (const [error, words] of cases) {
      expect(syncFailure(error)).toMatch(words);
      expect(syncFailure(error)).not.toContain("10.0.0.1");
      expect(syncFailure(error)).not.toContain("token");
    }
  });
});

describe("the screen", () => {
  test("shows a card with its switch, language and state, and no star count", () => {
    const html = render([card()]);
    expect(html).toContain("Synced from GitHub. Switch on the ones visitors should see.");
    expect(html).toMatch(/role="switch" aria-checked="true" aria-label="Show trail-map"/);
    expect(html).toContain("TypeScript");
    expect(html).toContain(">Live</span>");
    expect(html.toLowerCase()).not.toContain("stars");
  });

  test("says in words why a project cannot be seen or read", () => {
    const html = render([
      card({ id: "1", blocked: "private", state: "hidden" }),
      card({ id: "2", blocked: "gone", state: "leaving" }),
      card({ id: "3", blocked: "withdrawn", state: "hidden" }),
      card({ id: "4", state: "unreadable", problems: ["Title: must be one line"] }),
    ]);
    expect(html).toContain("Private on GitHub, so visitors cannot see it.");
    expect(html).toContain("No longer public on GitHub, so visitors cannot see it.");
    expect(html).toContain("Withdrawn, so visitors cannot see it.");
    expect(html).toContain("Title: must be one line");
    expect(html).toContain("Leaving at next release");
    expect(html).not.toContain(">Live</span>");
  });

  test("an empty list says how to start", () => {
    const html = render([], "");
    expect(html).toContain("No projects yet. Write your GitHub name and press Sync now.");
    expect(html).toContain("GitHub name");
  });

  test("two cards with one id are refused", () => {
    expect(() => render([card(), card()])).toThrow("listed twice");
  });

  test("a move swaps two neighbours and stops at the ends", () => {
    const cards = [card({ id: "1" }), card({ id: "2" }), card({ id: "3" })];
    const ids = (list: readonly ProjectCard[]) => list.map((each) => each.id);
    expect(ids(swapped(cards, "2", -1))).toEqual(["2", "1", "3"]);
    expect(ids(swapped(cards, "1", -1))).toEqual(["1", "2", "3"]);
    expect(ids(swapped(cards, "3", 1))).toEqual(["1", "2", "3"]);
    expect(() => swapped(cards, "9", 1)).toThrow("not on the screen");
  });

  test("an answer is remembered even while a later press is still waiting", () => {
    const before = [card({ shown: true })];
    const off = [card({ shown: false })];
    expect(settled(before, off, 1)).toEqual({ held: off, show: null });
    expect(settled(off, "refused", 0)).toEqual({ held: off, show: off });
    expect(settled(before, off, 0)).toEqual({ held: off, show: off });
    expect(settled(before, null, 0)).toEqual({ held: before, show: null });
    expect(() => settled(before, off, -1)).toThrow("fewer than none");
  });

  test("offers the statuses the site knows and never calls another state Live", () => {
    expect(STATUS_CHOICES.map((choice) => choice.value)).toEqual([...PROJECT_STATUSES]);
    const live = Object.entries(STATE_TAGS).filter(([, tag]) => tag.words === "Live");
    expect(live.map(([state]) => state)).toEqual(["live"]);
  });
});
