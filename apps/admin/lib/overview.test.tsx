import { describe, expect, test } from "bun:test";
import { DEFAULT_FEATURES } from "@myblog/site/features";
import type { ReleaseSummary } from "@myblog/site/release";
import type { ReviewChange } from "@myblog/ui/admin/MakeLive";
import { OverviewScreen } from "@myblog/ui/admin/Overview";
import { renderToStaticMarkup } from "react-dom/server";
import type { Database } from "./database.ts";
import type { HealthRow } from "./health.ts";
import { healthSteps, overviewOf, type Read, readOverview, wentLive } from "./overview.ts";

const change = (n: number, more: Partial<ReviewChange> = {}): ReviewChange => ({
  key: `shelf:${n}`,
  title: `Sample book ${n}`,
  area: "Shelf",
  happened: "new",
  urgent: false,
  ...more,
});

const released = (
  id: string,
  at: string,
  changes: ReleaseSummary["changes"],
  state: ReleaseSummary["state"] = "applied",
) =>
  ({
    id,
    state,
    runAt: at,
    appliedAt: state === "applied" ? at : null,
    failure: null,
    changes,
  }) as ReleaseSummary;

const essay = (title: string, how: "new" | "edited" | "removed" = "new") =>
  ({ kind: "article", id: title, title, change: how }) as ReleaseSummary["changes"][number];

const review: Read["review"] = {
  token: "t",
  everReleased: true,
  searchBehind: false,
  changes: [],
  unreadable: [],
  blockers: [],
};

const stats = { ...DEFAULT_FEATURES, stats: true };
const read = (more: Partial<Read> = {}): Read => ({
  review,
  releases: [],
  health: [],
  features: stats,
  ...more,
});

const shown = (more: Partial<Read> = {}) =>
  renderToStaticMarkup(<OverviewScreen overview={overviewOf(read(more)).data} />);

const waitingFor = (count: number) =>
  shown({ review: { ...review, changes: Array.from({ length: count }, (_, i) => change(i + 1)) } });

describe("waiting to go live", () => {
  test("nothing waiting draws no waiting block", () => {
    const html = waitingFor(0);
    expect(html).toContain("Went live recently");
    expect(html).not.toContain("Waiting to go live");
  });

  test("one change shows its title, area, tag and the Review button", () => {
    const html = waitingFor(1);
    expect(html).toContain("Waiting to go live");
    expect(html).toContain("Sample book 1");
    expect(html).toContain(">Shelf<");
    expect(html).toContain(">New<");
    expect(html).toContain(">Review</a>");
    expect(html).not.toContain("more change");
  });

  test("five are all listed with no line about more", () => {
    expect(waitingFor(5)).toContain("Sample book 5");
    expect(waitingFor(5)).not.toContain("more change");
  });

  test("more than five stops at five and says how many more", () => {
    expect(waitingFor(6)).toContain("1 more change is waiting.");
    const html = waitingFor(12);
    expect(html).not.toContain("Sample book 6");
    expect(html).toContain("7 more changes are waiting.");
  });

  test("only the rows drawn are sent to the browser", () => {
    const changes = Array.from({ length: 300 }, (_, i) => change(i + 1));
    const { data } = overviewOf(read({ review: { ...review, changes } }));
    expect([data.waiting.length, data.more]).toEqual([5, 295]);
  });

  test("each kind of change has its own words", () => {
    const html = shown({
      review: {
        ...review,
        changes: [
          change(1, { happened: "edited" }),
          change(2, { happened: "removed" }),
          change(3, { happened: "private" }),
          change(4, { happened: "private", urgent: true }),
          change(5, { happened: "switched", detail: "Turned off: Shelf." }),
        ],
      },
    });
    for (const word of ["Edited", "Removed", "Private", "Urgent", "Turned off"]) {
      expect(html).toContain(`>${word}<`);
    }
  });

  test("a switch that goes one way or both ways is named so", () => {
    const tag = (detail: string) =>
      shown({ review: { ...review, changes: [change(1, { happened: "switched", detail })] } });
    expect(tag("Turned on: Shelf.")).toContain(">Turned on<");
    expect(tag("Turned on: Chat. Turned off: Shelf.")).toContain(">Switched<");
  });

  test("the same change listed twice is refused", () => {
    expect(() => shown({ review: { ...review, changes: [change(1), change(1)] } })).toThrow(
      "listed twice",
    );
  });

  test("the top bar gets the same number, so nothing is read twice", () => {
    const changes = [change(1), change(2)];
    expect(overviewOf(read({ review: { ...review, changes } })).waiting).toBe(2);
  });

  test("a live copy that cannot be read is not counted as nothing waiting", () => {
    const lost = { title: "A lost essay", sentence: "Go back.", href: "/live#earlier" };
    const overview = overviewOf(read({ review: { ...review, token: "", blockers: [lost] } }));
    expect(overview.waiting).toBeNull();
    expect(overview.data.attention).toEqual([lost]);
  });
});

describe("went live recently", () => {
  test("takes the four newest changes, newest release first, with what happened", () => {
    const went = wentLive([
      released("3", "2026-03-03T00:00:00.000Z", [essay("c1"), essay("c2", "edited")]),
      released("2", "2026-03-02T00:00:00.000Z", [essay("b1", "removed")]),
      released("1", "2026-03-01T00:00:00.000Z", [essay("a1"), essay("a2")]),
    ]);
    expect(went.map(({ title, note }) => [title, note])).toEqual([
      ["c1", "New essay"],
      ["c2", "Edited essay"],
      ["b1", "Removed essay"],
      ["a1", "New essay"],
    ]);
  });

  test("a shelf entry and the site settings have their own words", () => {
    const of = (kind: string, how: string) =>
      wentLive([
        released("1", "2026-03-01T00:00:00.000Z", [
          { kind, id: "x", title: "X", change: how } as ReleaseSummary["changes"][number],
        ]),
      ])[0]?.note;
    expect(of("shelf", "new")).toBe("Added to shelf");
    expect(of("site", "edited")).toBe("Edited");
  });

  test("a refused or waiting release never counts as live", () => {
    const went = wentLive([
      released("2", "2026-03-02T00:00:00.000Z", [essay("refused")], "failed"),
      released("1", "2026-03-01T00:00:00.000Z", [essay("later")], "scheduled"),
    ]);
    expect(went).toEqual([]);
  });

  test("an applied release with no time is refused", () => {
    const broken = { ...released("1", "2026-03-01T00:00:00.000Z", [essay("x")]), appliedAt: null };
    expect(() => wentLive([broken])).toThrow("no time");
  });

  test("nothing ever released says so once something waits", () => {
    const html = shown({ review: { ...review, everReleased: false, changes: [change(1)] } });
    expect(html).toContain("Nothing has gone live yet.");
  });

  test("the date is written in UTC before the browser's own zone is known", () => {
    const at = `${new Date().getFullYear()}-03-01T23:30:00.000Z`;
    const html = shown({ releases: [released("1", at, [essay("Late essay")])] });
    expect(html).toContain(`dateTime="${at}"`);
    expect(html).toContain(">Mar 1<");
  });

  test("the year is judged in the same zone the day is written in", () => {
    const zone = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      const at = `${new Date().getFullYear()}-01-01T02:00:00.000Z`;
      expect(shown({ releases: [released("1", at, [essay("Early essay")])] })).toContain(">Jan 1<");
    } finally {
      process.env.TZ = zone ?? "UTC";
    }
  });

  test("a date from another year says which year", () => {
    const html = shown({
      releases: [released("1", "2019-03-01T12:00:00.000Z", [essay("Old essay")])],
    });
    expect(html).toContain(">Mar 1, 2019<");
  });
});

describe("a new site", () => {
  const fresh = { ...review, everReleased: false };

  test("says what to do first, with links, and no empty history", () => {
    const html = shown({ review: fresh });
    for (const href of ["/profile", "/writing", "/projects", "/shelf"]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html).toContain("Start here");
    expect(html).not.toContain("Went live recently");
    expect(html).not.toContain("Needs your attention");
  });

  test("does not suggest a part that is switched off", () => {
    const html = shown({ review: fresh, features: { ...stats, projects: false } });
    expect(html).not.toContain('href="/projects"');
  });

  test("a migrated database, with its own settings waiting and no profile, still starts here", () => {
    const settings = change(1, { key: "site:site", title: "Site settings", area: "Settings" });
    const missing = { title: "Profile", sentence: "It is missing.", href: "/profile" };
    const html = shown({ review: { ...fresh, changes: [settings], blockers: [missing] } });
    expect(html).toContain("Start here");
    expect(html).toContain("Waiting to go live");
    expect(html).not.toContain("Needs your attention");
    expect(html).not.toContain("Went live recently");
  });

  test("keeps a blocker that no first step replaces", () => {
    const other = { title: "A page", sentence: "It links to nothing.", href: null };
    const html = shown({ review: { ...fresh, blockers: [other] } });
    expect(html).toContain("Needs your attention");
    expect(html).toContain("It links to nothing.");
  });

  test("still lists what cannot be read", () => {
    const lost = { title: "An old fact", sentence: "Body is too long.", href: null };
    const html = shown({ review: { ...fresh, unreadable: [lost] } });
    expect(html).toContain("Needs your attention");
  });

  test("stops suggesting once something waits", () => {
    expect(shown({ review: { ...fresh, changes: [change(1)] } })).not.toContain("Start here");
  });
});

describe("needs your attention", () => {
  const blocker = { title: "Settings", sentence: "It is not filled in yet.", href: "/settings" };
  const unread = { title: "An old fact", sentence: "Body is too long.", href: null };

  test("is absent when nothing is wrong", () => {
    expect(shown()).not.toContain("Needs your attention");
  });

  test("lists what blocks going live with a link to the screen", () => {
    const html = shown({ review: { ...review, changes: [change(1)], blockers: [blocker] } });
    expect(html).toContain("Needs your attention");
    expect(html).toContain("It is not filled in yet.");
    expect(html).toContain('href="/settings"');
    expect(html).toContain("Open Settings");
  });

  test("lists an unreadable item and says when no screen edits it", () => {
    const html = shown({ review: { ...review, unreadable: [unread] } });
    expect(html).toContain("An old fact");
    expect(html).toContain("Body is too long. No screen edits this yet.");
  });

  test("takes only broken health rows, in plain words", () => {
    const row = (key: string, status: HealthRow["status"], detail = "failed at x: boom") => ({
      key,
      label: `${key} label`,
      status,
      detail,
    });
    const steps = healthSteps([
      row("sync", "error"),
      row("deploy", "error"),
      row("search", "warn"),
      row("backup", "not built"),
      row("budget", "error", "could not be read: boom"),
      row("pins", "ok"),
    ]);
    expect(steps).toEqual([
      { title: "sync label", sentence: "The last GitHub sync failed.", href: "/projects" },
      {
        title: "deploy label",
        sentence: "The last rebuild of your public site did not start.",
        href: "/health",
      },
      { title: "budget label", sentence: "This could not be checked.", href: "/health" },
    ]);
    expect(healthSteps([row("pins", "error")])[0]?.sentence).toBe(
      "An essay file cannot be loaded.",
    );
  });
});

describe("visitor stats", () => {
  test("switched on, one plain sentence stands where the numbers will be", () => {
    expect(shown()).toContain("Visitor numbers will show here once the public site counts visits.");
  });

  test("switched off, the page follows the mockup: a note, a way to turn them on, what waits and what went live", () => {
    const html = shown({
      features: DEFAULT_FEATURES,
      review: { ...review, changes: [change(1)] },
      releases: [released("1", "2026-03-01T00:00:00.000Z", [essay("x")])],
    });
    expect(html).toContain("Visitor stats are off, so there is nothing to chart.");
    expect(html).toContain("Turn on stats");
    expect(html).toContain("Waiting to go live");
    expect(html).toContain("Went live recently");
    expect(html).not.toContain("Visitor numbers will show here");
  });

  test("features that cannot be read are not called off", () => {
    expect(shown({ features: null })).not.toContain("Visitor stats are off");
  });
});

describe("long titles", () => {
  test("are shown whole, and their markup stays text", () => {
    const title = `<b>${"averyveryverylongword".repeat(8)}</b>`;
    const html = shown({ review: { ...review, changes: [change(1, { title })] } });
    expect(html).toContain(`&lt;b&gt;${"averyveryverylongword".repeat(8)}&lt;/b&gt;`);
  });
});

describe("a database that does not answer", () => {
  test("gives nothing to draw instead of failing, when broken or hung", async () => {
    const broken: Database = () => Promise.reject(new Error("down"));
    const hung: Database = () => new Promise(() => {});
    expect(await readOverview(broken)).toBeNull();
    expect(await readOverview(hung, 20)).toBeNull();
  });

  test("shows one plain sentence and nothing else", () => {
    const html = renderToStaticMarkup(<OverviewScreen overview={null} />);
    expect(html).toContain("Your changes could not be read.");
    expect(html).not.toContain("Waiting to go live");
    expect(html).not.toContain("adm-sheet");
  });
});
