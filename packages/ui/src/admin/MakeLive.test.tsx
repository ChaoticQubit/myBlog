import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  type BackPlan,
  BackView,
  DoneView,
  HistoryView,
  LiveCount,
  type Past,
  type Review,
  ReviewView,
} from "./MakeLive";

const nothing = () => {};

const review: Review = {
  token: "t",
  everReleased: true,
  searchBehind: false,
  changes: [
    { key: "shelf:1", title: "A sample book", area: "Shelf", happened: "new", urgent: false },
    { key: "article:2", title: "An essay", area: "Writing", happened: "private", urgent: false },
    {
      key: "fact:3",
      title: "Works in Go",
      area: "Persona",
      happened: "removed",
      detail: "You withdrew this fact.",
      urgent: true,
    },
  ],
  unreadable: [{ title: "Broken note", sentence: "Title is too long.", href: "/unfinished" }],
  blockers: [{ title: "Site settings", sentence: "It is missing.", href: null }],
};

const drawn = (over: Partial<Parameters<typeof ReviewView>[0]> = {}) =>
  renderToStaticMarkup(
    <ReviewView
      review={review}
      left={new Set()}
      refused={[]}
      sending={false}
      onToggle={nothing}
      onShip={nothing}
      {...over}
    />,
  );

const boxes = (html: string) => html.match(/<input type="checkbox"[^>]*>/g) ?? [];

describe("the review", () => {
  test("names every change, its area and what happened, all picked", () => {
    const html = drawn();
    for (const text of ["A sample book", "New in Shelf", "An essay", "Went private in Writing"]) {
      expect(html).toContain(text);
    }
    expect(html).toContain("Removed in Persona");
    expect(boxes(html)).toHaveLength(3);
    expect(boxes(html).every((box) => box.includes("checked"))).toBe(true);
    expect(html).toContain("These 3 changes go to your public site.");
  });

  test("links to the earlier versions only where they are on another page", () => {
    expect(drawn({ onClose: nothing })).toContain('href="/live#earlier"');
    expect(drawn()).not.toContain('href="/live#earlier"');
  });

  test("counts only what is still picked and refuses to send nothing", () => {
    expect(drawn({ left: new Set(["shelf:1"]) })).toContain("These 2 changes go");
    const none = drawn({ left: new Set(["shelf:1", "article:2", "fact:3"]) });
    expect(none).toContain("Nothing is picked");
    expect(none).toMatch(/<button[^>]*disabled=""[^>]*>Make it live<\/button>/);
  });

  test("marks an urgent change in words", () => {
    expect(drawn()).toMatch(/Urgent[\s\S]*Works in Go|Works in Go[\s\S]*Urgent/);
    expect(drawn()).toContain("You withdrew this fact.");
  });

  test("lists what cannot be read and what blocks, linked where a screen exists", () => {
    const html = drawn();
    expect(html).toContain('href="/unfinished"');
    expect(html).toContain("Broken note");
    expect(html).toContain("Title is too long.");
    expect(html).toContain("No screen edits this yet.");
  });

  test("shows the problems of a refused release in place of the earlier ones", () => {
    const html = drawn({
      refused: [{ title: "An essay", sentence: "It uses an image.", href: "/writing" }],
    });
    expect(html).toContain("Nothing went live");
    expect(html).toContain("It uses an image.");
    expect(html).not.toContain("It is missing.");
  });

  test("offers a preview first and no undo", () => {
    expect(drawn()).toContain(">Preview first</button>");
    expect(drawn()).not.toMatch(/undo/i);
  });

  test("says so when nothing is waiting", () => {
    const html = drawn({ review: { ...review, changes: [], blockers: [], unreadable: [] } });
    expect(html).toContain("Nothing is waiting");
    expect(boxes(html)).toHaveLength(0);
    expect(html).not.toContain(">Make it live</button>");
  });

  test("says so before anything was ever live", () => {
    const empty = { ...review, everReleased: false, changes: [], blockers: [], unreadable: [] };
    expect(drawn({ review: empty })).toContain("Nothing is on your public site yet");
    expect(drawn({ review: { ...review, everReleased: false } })).toContain("first time");
  });

  test("trips on two changes with one key", () => {
    const twice = [review.changes[0], review.changes[0]] as Review["changes"];
    expect(() => drawn({ review: { ...review, changes: twice } })).toThrow("listed twice");
  });
});

const plan: BackPlan = {
  id: "4",
  when: "2026-12-20T10:00:00.000Z",
  token: "t",
  blockers: [],
  lines: [
    { key: "shelf:1", title: "Old diary", area: "Shelf", effect: "returns", mark: "private" },
    { key: "fact:2", title: "Old claim", area: "Persona", effect: "returns", mark: "withdrawn" },
    { key: "shelf:3", title: "Gone book", area: "Shelf", effect: "returns", mark: "gone" },
    { key: "shelf:4", title: "New book", area: "Shelf", effect: "leaves", mark: null },
    { key: "profile:profile", title: "Profile", area: "Profile", effect: "changes", mark: null },
    { key: "settings:settings", title: "Site", area: "Settings", effect: "changes", mark: "off" },
  ],
};

const back = (over: Partial<Parameters<typeof BackView>[0]> = {}) =>
  renderToStaticMarkup(
    <BackView
      plan={plan}
      confirmed={false}
      sending={false}
      onConfirm={nothing}
      onBack={nothing}
      {...over}
    />,
  );

describe("going back", () => {
  test("lists what returns, what leaves and what changes", () => {
    const html = back();
    expect(html).toContain("Comes back to your public site");
    expect(html).toContain("Leaves your public site");
    expect(html).toContain("Changes back");
    for (const line of plan.lines) expect(html).toContain(line.title);
  });

  test("says in words what you had taken down since", () => {
    const html = back();
    expect(html).toContain("You made this private");
    expect(html).toContain("You withdrew this");
    expect(html).toContain("You removed this");
    expect(html).toContain("3 things you took down or made private will be public again.");
  });

  test("needs a second confirmation before the button works", () => {
    expect(back()).toContain("Yes, change my public site back");
    expect(back()).toMatch(/<button[^>]*disabled=""[^>]*>Go back to this version/);
    expect(back({ confirmed: true })).not.toMatch(/disabled=""[^>]*>Go back to this version/);
  });

  test("offers no button when going back is blocked", () => {
    const html = back({
      plan: { ...plan, lines: [], blockers: [{ title: "X", sentence: "Y.", href: null }] },
    });
    expect(html).not.toContain("Go back to this version");
  });
});

describe("after a release", () => {
  const done = (rebuild: "not_connected" | "requested" | "failed", search: "done" | "behind") =>
    renderToStaticMarkup(
      <DoneView
        shipped={{ count: 2, rebuild, search }}
        retrying={false}
        onRetry={nothing}
        previous="3"
      />,
    );

  test("says plainly that no site is connected, with no rebuild button", () => {
    const html = done("not_connected", "done");
    expect(html).toContain("2 changes are live now.");
    expect(html).toContain("not connected yet, so it was not rebuilt");
    expect(html).not.toContain("<button");
    expect(html).toContain('href="/live?back=3"');
  });

  test("words the other two rebuild results", () => {
    expect(done("requested", "done")).toContain("being rebuilt");
    expect(done("failed", "done")).toContain("rebuild did not start");
  });

  test("says search is behind and offers to try again", () => {
    const html = done("not_connected", "behind");
    expect(html).toContain("Search is still catching up");
    expect(html).toMatch(/<button[^>]*>Try search again<\/button>/);
  });
});

describe("the list of versions", () => {
  const releases: Past[] = [
    {
      id: "9",
      when: "2026-12-21T10:00:00.000Z",
      state: "waiting",
      changes: [],
    },
    {
      id: "4",
      when: "2026-12-20T10:00:00.000Z",
      state: "live",
      changes: [{ title: "A sample book", happened: "new" }],
    },
    {
      id: "3",
      when: "2026-12-19T10:00:00.000Z",
      state: "earlier",
      changes: Array.from({ length: 9 }, (_, at) => ({
        title: `Entry ${at}`,
        happened: "edited" as const,
      })),
    },
  ];
  const html = renderToStaticMarkup(<HistoryView releases={releases} />);

  test("says when, how many and what, and which one is live", () => {
    expect(html).toContain('dateTime="2026-12-20T10:00:00.000Z"');
    expect(html).toContain("20 December 2026");
    expect(html).toContain("1 change");
    expect(html).toContain("9 changes");
    expect(html).toContain("A sample book");
    expect(html).toContain("and 3 more");
    expect(html.match(/Live now/g)).toHaveLength(1);
  });

  test("offers going back to earlier versions only", () => {
    expect(html.match(/href="\/live\?back=/g)).toHaveLength(1);
    expect(html).toContain('href="/live?back=3"');
  });

  test("has a plain empty state", () => {
    expect(renderToStaticMarkup(<HistoryView releases={[]} />)).toContain("No versions yet");
  });
});

describe("the top bar count", () => {
  const label = (count: number | null) => renderToStaticMarkup(<LiveCount count={count} />);

  test("shows the number, nothing at zero and a word when it is unknown", () => {
    expect(label(3)).toContain(">3<");
    expect(label(0)).toBe("Make it live");
    expect(label(null)).toContain("not counted");
  });

  test("trips on a number that cannot be a count", () => {
    expect(() => label(-1)).toThrow("count");
  });
});
