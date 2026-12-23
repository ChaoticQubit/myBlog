import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { unlabelledControls } from "../lib/label-check";
import {
  columnsFor,
  countsLine,
  emptyWords,
  newEssayPress,
  type PressState,
  shownIn,
  statusTags,
  type WritingRow,
  WritingScreen,
} from "./WritingScreen";

const row = (id: string, over: Partial<WritingRow> = {}): WritingRow => ({
  id,
  href: `/writing-try/${id}`,
  title: `Title ${id}`,
  date: "2026-12-17",
  tags: ["tools", "setup"],
  ready: true,
  state: "live",
  ...over,
});
const stats = { daily: [0, 2, 4], views: 1988, finished: 58 };
const view = (articles: WritingRow[]) =>
  renderToStaticMarkup(<WritingScreen articles={articles} onNew={async () => null} />);
const headings = (html: string) =>
  [...html.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((match) => match[1]);
const never = () => new Promise<string | null>(() => {});

describe("the head of the screen", () => {
  test("counts essays that are ready and drafts, in the singular too", () => {
    expect(countsLine([])).toBe("0 essays and 0 drafts");
    expect(countsLine([row("a"), row("b", { ready: false })])).toBe("1 essay and 1 draft");
    expect(
      countsLine([row("a"), row("b"), row("c", { ready: false }), row("d", { ready: false })]),
    ).toBe("2 essays and 2 drafts");
  });

  test("shows the title, the counts, the button and the three-way filter", () => {
    const html = view([row("a")]);
    expect(html).toContain("<h1>Writing</h1>");
    expect(html).toContain("1 essay and 0 drafts");
    expect(html).toContain("New essay");
    expect(html).toMatch(/aria-pressed="true"[^>]*>All<.*>Ready<.*>Drafts</);
    expect(unlabelledControls(html)).toEqual([]);
  });

  test("filters by the ready mark, not by what is live", () => {
    const rows = [row("a"), row("b", { ready: false, state: "live" }), row("c", { state: "new" })];
    const ids = (filter: "all" | "ready" | "drafts") => shownIn(rows, filter).map((r) => r.id);
    expect(ids("all")).toEqual(["a", "b", "c"]);
    expect(ids("ready")).toEqual(["a", "c"]);
    expect(ids("drafts")).toEqual(["b"]);
  });
});

describe("a row", () => {
  test("links the essay to its address with a real link named by its title", () => {
    const html = view([row("a")]);
    expect(html).toMatch(/<a [^>]*href="\/writing-try\/a"[^>]*>Title a<\/a>/);
    const extra = [...html.matchAll(/<span aria-hidden="true"><a [^>]*>/g)];
    expect(extra.length).toBeGreaterThan(0);
    for (const [link] of extra) {
      expect(link).toContain('tabindex="-1"');
      expect(link).toContain('href="/writing-try/a"');
    }
  });

  test("shows the date and the tags under the title", () => {
    expect(view([row("a")])).toContain("Dec 17, 2026 · tools, setup");
    expect(view([row("a", { tags: [] })])).not.toContain("·");
  });

  test("says Untitled and No date yet in place of nothing", () => {
    const html = view([row("a", { title: "  ", date: null, tags: [] })]);
    expect(html).toMatch(/>Untitled<\/a>/);
    expect(html).toContain("No date yet");
    expect(view([row("a", { date: "" })])).toContain("No date yet");
  });

  test("prints a date it cannot read as it stands instead of claiming there is none", () => {
    expect(view([row("a", { date: "spring" })])).toContain("spring");
    expect(view([row("a", { date: "2026-13-45" })])).toContain("2026-13-45");
  });
});

describe("status against the live site", () => {
  const words = (ready: boolean, state: WritingRow["state"]) =>
    statusTags(row("a", { ready, state })).map((tag) => tag.words);

  test("uses the shelf's words for an essay marked ready", () => {
    expect(words(true, "live")).toEqual(["Live"]);
    expect(words(true, "new")).toEqual(["New, not live"]);
    expect(words(true, "edited")).toEqual(["Edited, not live"]);
    expect(words(true, "hidden")).toEqual(["Hidden"]);
    expect(words(true, "leaving")).toEqual(["Leaving at the next release"]);
    expect(words(true, "unreadable")).toEqual(["Unreadable"]);
    expect(words(true, "unknown")).toEqual(["State unknown"]);
  });

  test("calls a draft a draft, and still says when visitors see it or nobody knows", () => {
    expect(words(false, "new")).toEqual(["Draft"]);
    expect(words(false, "hidden")).toEqual(["Draft"]);
    expect(words(false, "live")).toEqual(["Draft", "Live"]);
    expect(words(false, "edited")).toEqual(["Draft", "Edited, not live"]);
    expect(words(false, "leaving")).toEqual(["Draft", "Leaving at the next release"]);
    expect(words(false, "unreadable")).toEqual(["Draft", "Unreadable"]);
    expect(words(false, "unknown")).toEqual(["Draft", "State unknown"]);
  });
});

describe("the numbers", () => {
  test("has no number columns while nothing is counted", () => {
    expect(headings(view([row("a"), row("b")]))).toEqual(["Essay", "Status"]);
    expect(headings(view([row("a", { stats: {} })]))).toEqual(["Essay", "Status"]);
    expect(headings(view([row("a", { stats: { daily: [] } })]))).toEqual(["Essay", "Status"]);
  });

  test("shows all three when the data has them and leaves an uncounted row blank", () => {
    const html = view([row("a", { stats }), row("b")]);
    expect(headings(html)).toEqual([
      "Essay",
      "Status",
      "Last 30 days",
      "Views",
      "Finished reading",
    ]);
    expect(html).toContain("1,988");
    expect(html).toContain("58%");
    expect(html).toContain("<polyline");
    expect(html.match(/<polyline/g)).toHaveLength(1);
    expect(html).not.toContain(">0<");
    expect(html).not.toContain("0%<");
  });

  test("shows only the columns some shown row has a number for", () => {
    expect(columnsFor([row("a", { stats: { views: 3 } })])).toEqual({
      daily: false,
      views: true,
      finished: false,
    });
    expect(columnsFor([row("a", { ready: false })])).toEqual({
      daily: false,
      views: false,
      finished: false,
    });
  });

  test("prints a counted zero of views, and no finished share for an essay nobody opened", () => {
    const html = view([row("a", { stats: { views: 0, finished: 0 } })]);
    expect(headings(html)).toEqual(["Essay", "Status", "Views"]);
    expect(html).toContain(">0<");
    expect(html).not.toContain("0%");
  });

  test("refuses numbers that cannot be true", () => {
    expect(() => view([row("a", { stats: { finished: 101 } })])).toThrow("finished");
    expect(() => view([row("a", { stats: { views: -1 } })])).toThrow("views");
  });
});

describe("empty states", () => {
  test("says nothing is written yet, with no table and no filter", () => {
    const html = view([]);
    expect(html).toContain("Nothing written yet.");
    expect(html).toContain("New essay");
    expect(html).not.toContain("<table");
    expect(html).not.toContain("Drafts</button>");
  });

  test("says why a filter shows nothing", () => {
    expect(emptyWords(3, "ready")).toBe("No essay is marked ready yet.");
    expect(emptyWords(3, "drafts")).toBe("No drafts. Every essay is marked ready.");
    for (const filter of ["all", "ready", "drafts"] as const) {
      expect(emptyWords(0, filter)).toStartWith("Nothing written yet.");
    }
  });
});

describe("pressing New essay", () => {
  const watch = (create: () => Promise<string | null>) => {
    const seen: PressState[] = [];
    let calls = 0;
    const press = newEssayPress(
      () => {
        calls++;
        return create();
      },
      (state) => seen.push(state),
    );
    return { press, seen, calls: () => calls };
  };

  test("shows that it is working and ignores a second press", () => {
    const { press, seen, calls } = watch(never);
    void press();
    void press();
    expect(calls()).toBe(1);
    expect(seen).toEqual([{ working: true, refused: null }]);
  });

  test("stays working after success, so the page can leave", async () => {
    const { press, seen, calls } = watch(async () => null);
    await press();
    await press();
    expect(calls()).toBe(1);
    expect(seen).toEqual([{ working: true, refused: null }]);
  });

  test("shows the sentence of a refusal and lets the owner press again", async () => {
    const { press, seen, calls } = watch(async () => "The database is read only.");
    await press();
    expect(seen.at(-1)).toEqual({ working: false, refused: "The database is read only." });
    await press();
    expect(calls()).toBe(2);
    expect(seen.at(-2)).toEqual({ working: true, refused: null });
  });

  test("says what happened when the request itself fails", async () => {
    const { press, seen } = watch(async () => {
      throw new Error("offline");
    });
    await press();
    expect(seen.at(-1)).toEqual({
      working: false,
      refused: "No answer came back. Reload to see whether the essay was made.",
    });
  });
});
