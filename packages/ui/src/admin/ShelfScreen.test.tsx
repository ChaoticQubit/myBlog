import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { unlabelledControls } from "../lib/label-check";
import {
  countLine,
  EntryForm,
  neighbours,
  type ShelfFields,
  type ShelfItem,
  ShelfScreen,
  shelfGroups,
  statusOf,
  visitorsLine,
  withStatus,
} from "./ShelfScreen";
import { createSaver, type Reply } from "./useSave";

const fields = (over: Partial<ShelfFields> = {}): ShelfFields => ({
  kind: "book",
  title: "Sample book",
  creator: "Sample Author",
  url: "",
  note: "",
  startedOn: "",
  finishedOn: "",
  position: "0",
  hidden: false,
  ...over,
});
const item = (id: string, over: Partial<ShelfFields> = {}, more: Partial<ShelfItem> = {}) => ({
  id,
  version: "v",
  fields: fields({ title: `Title ${id}`, ...over }),
  state: "live" as const,
  ...more,
});
const view = (entries: ShelfItem[]) =>
  renderToStaticMarkup(<ShelfScreen data={{ entries }} saveUrl="/shelf/save" />);
const titlesIn = (html: string) => [...html.matchAll(/Title \w+/g)].map((match) => match[0]);

describe("status through the dates", () => {
  test("reads a finish date as finished, a start alone as now, neither as no dates", () => {
    expect(statusOf(fields({ startedOn: "2026-01-01", finishedOn: "2026-02-01" }))).toBe(
      "finished",
    );
    expect(statusOf(fields({ finishedOn: "2026-02-01" }))).toBe("finished");
    expect(statusOf(fields({ startedOn: "2026-01-01" }))).toBe("now");
    expect(statusOf(fields())).toBe("undated");
  });

  test("sets the dates that make the chosen status true and keeps the ones that already do", () => {
    const today = "2026-12-22";
    const started = fields({ startedOn: "2026-01-01" });
    expect(withStatus(fields(), "now", today)).toMatchObject({ startedOn: today, finishedOn: "" });
    expect(withStatus(started, "finished", today)).toMatchObject({
      startedOn: "2026-01-01",
      finishedOn: today,
    });
    expect(withStatus(fields({ finishedOn: "2026-03-01" }), "now", today)).toMatchObject({
      startedOn: today,
      finishedOn: "",
    });
    expect(withStatus(fields({ startedOn: "2027-01-01" }), "finished", today).finishedOn).toBe(
      "2027-01-01",
    );
    expect(withStatus(started, "undated", today)).toMatchObject({
      startedOn: "",
      finishedOn: "",
    });
    for (const status of ["now", "finished", "undated"] as const) {
      expect(statusOf(withStatus(started, status, today))).toBe(status);
    }
    expect(() => withStatus(fields(), "now", "today")).toThrow("today is not a date");
  });

  test("groups the entries in the order they came", () => {
    const groups = shelfGroups([
      item("a", { finishedOn: "2026-01-01" }),
      item("b", { startedOn: "2026-01-01" }),
      item("c"),
      item("d", { startedOn: "2026-02-01" }),
    ]);
    expect(groups.now.map((each) => each.id)).toEqual(["b", "d"]);
    expect(groups.finished.map((each) => each.id)).toEqual(["a"]);
    expect(groups.undated.map((each) => each.id)).toEqual(["c"]);
  });

  test("finds the entries on each side within one group", () => {
    const group = [item("a"), item("b"), item("c")];
    expect(neighbours(group, "b")).toEqual({ earlier: "a", later: "c" });
    expect(neighbours(group, "a")).toEqual({ earlier: undefined, later: "b" });
    expect(neighbours(group, "z")).toEqual({ earlier: undefined, later: undefined });
  });
});

describe("the shelf screen", () => {
  test("counts what is there in words", () => {
    expect(countLine(0)).toBe("Nothing on the shelf yet");
    expect(countLine(1)).toBe("1 book, film or game");
    expect(countLine(9)).toBe("9 books, films and games");
    expect(() => countLine(-1)).toThrow("a count");
  });

  test("shows what is going on now, then finished, then the rest under their headings", () => {
    const html = view([
      item("c"),
      item("a", { finishedOn: "2026-01-01" }),
      item("b", { startedOn: "2026-01-01", kind: "game" }),
    ]);
    expect(titlesIn(html)).toEqual(expect.arrayContaining(["Title a", "Title b", "Title c"]));
    expect(html.indexOf("Playing now")).toBeGreaterThan(0);
    expect(html.indexOf("Playing now")).toBeLessThan(html.indexOf(">Finished<"));
    expect(html.indexOf(">Finished<")).toBeLessThan(html.indexOf("Title a"));
    expect(html.indexOf("Title a")).toBeLessThan(html.indexOf(">No dates yet<"));
    expect(html.indexOf(">No dates yet<")).toBeLessThan(html.indexOf("Title c"));
  });

  test("offers the three kinds and no heading for a group with nothing in it", () => {
    const html = view([item("a", { finishedOn: "2026-01-01" })]);
    for (const label of ["All", "Books", "Films", "Games"]) expect(html).toContain(`>${label}<`);
    expect(html).not.toContain("No dates yet");
  });

  test("says what to do when the shelf is empty", () => {
    const html = view([]);
    expect(html).toContain("Press Add to shelf");
    expect(html).not.toContain(">Finished<");
  });

  test("says each entry's state in words and never Live for one that is not", () => {
    const words = {
      live: "Live",
      new: "New, not live",
      edited: "Edited, not live",
      hidden: "Hidden",
      leaving: "Leaving at the next release",
      unreadable: "Unreadable",
      unknown: "State unknown",
    } as const;
    for (const [state, expected] of Object.entries(words)) {
      const html = view([
        item("a", { finishedOn: "2026-01-01" }, { state: state as keyof typeof words }),
      ]);
      expect(html).toContain(`>${expected}<`);
      if (state !== "live") expect(html).not.toContain(">Live<");
    }
    const broken = view([item("a", {}, { state: "unreadable", reason: "Note is too long" })]);
    expect(broken).toContain("Note is too long");
  });

  test("never says visitors cannot see an entry that is still live", () => {
    const still = "Visitors still see it until the next Make it live.";
    for (const state of ["live", "edited", "leaving"] as const) {
      expect(visitorsLine({ state, hidden: true, saved: true })).toBe(still);
    }
    for (const state of ["unreadable", "unknown"] as const) {
      expect(visitorsLine({ state, hidden: true, saved: true })).toBe(
        "Visitors may still see it until the next Make it live.",
      );
    }
    for (const state of ["new", "hidden"] as const) {
      expect(visitorsLine({ state, hidden: true, saved: true })).toBe("Visitors cannot see this.");
    }
    expect(visitorsLine({ state: undefined, hidden: true, saved: true })).toBe(
      "Visitors cannot see this. New entries start hidden.",
    );
    expect(visitorsLine({ state: "live", hidden: false, saved: true })).toBe(
      "Visitors can see this.",
    );
    expect(visitorsLine({ state: "live", hidden: false, saved: false })).toBe(
      "Visitors see this after the next Make it live.",
    );
  });

  test("says who will see a new entry as the switch has it", () => {
    expect(visitorsLine({ state: undefined, hidden: false, saved: false })).toBe(
      "Visitors see this after the next Make it live.",
    );
  });

  test("never claims a choice that could not be saved", () => {
    expect(visitorsLine({ state: undefined, hidden: false, saved: false, kept: true })).toBe(
      "Not saved yet. Visitors cannot see this. New entries start hidden.",
    );
    expect(visitorsLine({ state: "live", hidden: true, saved: false, kept: false })).toBe(
      "Not saved yet. Visitors can see this.",
    );
    expect(visitorsLine({ state: "new", hidden: false, saved: false, kept: false })).toBe(
      "Visitors see this after the next Make it live.",
    );
  });

  test("lets the owner choose who sees a new entry before it is stored", () => {
    const html = renderToStaticMarkup(
      <EntryForm
        url="/shelf/save"
        entry={undefined}
        kind="book"
        look={undefined}
        around={{}}
        focus={undefined}
        closer={{ current: () => {} }}
        onStored={() => {}}
        onMoved={() => {}}
        onClose={() => {}}
      />,
    );
    const toggle = html.match(/<button[^>]*role="switch"[^>]*>/)?.[0] ?? "";
    expect(toggle).toContain('aria-checked="false"');
    expect(toggle).not.toContain("disabled");
    expect(html).not.toMatch(/maxlength/i);
  });

  test("a switch flipped while the first save runs is sent after it, to the stored entry", async () => {
    const sent: { version: string | null; value: { id: string | null; hidden: boolean } }[] = [];
    let answer = (_: Reply<{ id: string }>) => {};
    const runs: (() => void)[] = [];
    const saver = createSaver<{ id: string | null; hidden: boolean }, { id: string }>({
      value: { id: null, hidden: true },
      version: null,
      adopt: (draft, stored) => ({ ...draft, id: stored.id }),
      post: (request) => {
        sent.push(request);
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
      setTimer: (run) => runs.push(run),
      clearTimer: () => {},
    });
    saver.edit({ id: null, hidden: true });
    runs.at(-1)?.();
    saver.edit({ id: null, hidden: false });
    answer({ kind: "answer", answer: { status: "saved", version: "v1", value: { id: "7" } } });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    runs.at(-1)?.();
    expect(sent[1]).toMatchObject({ version: "v1", value: { id: "7", hidden: false } });
  });

  test("labels every control", () => {
    expect(unlabelledControls(view([item("a")]))).toEqual([]);
  });
});
