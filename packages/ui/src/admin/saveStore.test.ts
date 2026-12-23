import { describe, expect, test } from "bun:test";
import { createSaveStore, follow, isTrouble, saveWords } from "./saveStore";

const store = () => {
  const made = createSaveStore();
  const heard: string[] = [];
  made.subscribe(() => heard.push(made.get().said));
  return { made, heard, now: () => made.get().kind, said: () => made.get().said };
};

describe("the words for the save state", () => {
  test("calls a saved page live only when the count is known to be none", () => {
    expect(saveWords("saved", 0)).toBe("Everything is live");
    expect(saveWords("saved", 2)).toBe("All edits saved");
    expect(saveWords("saved", null)).toBe("All edits saved");
    expect(saveWords("saving", 0)).toBe("Saving");
    expect(saveWords("unsaved", 0)).toBe("Unsaved changes");
  });

  test("treats a lost connection as trouble and an ordinary save as calm", () => {
    expect(["retrying", "field", "lost", "refused", "conflict"].every(isTrouble as never)).toBe(
      true,
    );
    expect(["saved", "unsaved", "saving"].some(isTrouble as never)).toBe(false);
  });
});

describe("what a page as a whole says", () => {
  test("says nothing until something on it saves", () => {
    const { made, now } = store();
    expect(now()).toBeNull();
    made.report("a", "saved");
    expect(now()).toBe("saved");
    expect(made.get().said).toBe("");
  });

  test("waits for both of two saves", () => {
    const { made, now, said } = store();
    made.report("a", "saving");
    made.report("b", "saving");
    made.report("a", "saved");
    expect(now()).toBe("saving");
    expect(said()).toBe("");
    made.report("b", "saved");
    expect(now()).toBe("saved");
    expect(said()).toBe("All edits saved");
  });

  test("never hides a failure behind a later good save of something else", () => {
    const { made, now, said } = store();
    made.report("a", "refused");
    made.report("b", "saving");
    made.report("b", "saved");
    expect(now()).toBe("refused");
    expect(said()).toBe("Not saved. The dashboard refused it.");
    made.report("a", "saved");
    expect(now()).toBe("saved");
  });

  test("says each outcome once, however many reports repeat it", () => {
    const { made, heard } = store();
    for (const kind of ["saved", "unsaved", "unsaved", "saving", "saved", "saved"] as const) {
      made.report("a", kind);
    }
    expect(heard.filter((words) => words !== "")).toEqual(["All edits saved"]);
  });

  test("leaves the telling to a source that announces for itself", () => {
    const { made, heard, now } = store();
    made.report("a", "saved");
    made.report("key", "saving", { quiet: true });
    made.report("key", "refused", { quiet: true });
    expect(now()).toBe("refused");
    made.report("key", "saving", { quiet: true });
    made.report("key", "saved", { quiet: true });
    expect(heard.every((words) => words === "")).toBe(true);
  });

  test("forgetting a source drops it without a word", () => {
    const { made, now, said } = store();
    made.report("a", "saved");
    made.report("b", "field");
    made.forget("b");
    expect(now()).toBe("saved");
    expect(said()).toBe("");
    made.forget("a");
    expect(now()).toBeNull();
    made.forget("a");
  });

  test("an open drawer takes over the telling and nothing is said twice", () => {
    const { made, said } = store();
    made.report("a", "saving");
    made.report("a", "saved");
    const release = made.hold();
    expect(made.get().drawers).toBe(1);
    expect(said()).toBe("");
    made.report("a", "saving");
    made.report("a", "saved");
    expect(said()).toBe("All edits saved");
    release();
    expect(made.get().drawers).toBe(0);
    expect(said()).toBe("");
    expect(release).toThrow("no drawer");
  });
});

describe("following a saver", () => {
  const saver = () => {
    let kind: "saved" | "unsaved" | "refused" = "saved";
    const listeners = new Set<() => void>();
    return {
      get: () => kind,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      move: (next: typeof kind) => {
        kind = next;
        for (const listener of listeners) listener();
      },
      listeners,
    };
  };
  const kindOf = (kind: "saved" | "unsaved" | "refused") => kind;

  test("keeps a saver that is let go until what it holds is stored", () => {
    const { made, now } = store();
    const one = saver();
    const following = follow(made, "a", one, kindOf);
    expect(now()).toBe("saved");
    one.move("unsaved");
    following.release();
    expect(now()).toBe("unsaved");
    one.move("refused");
    expect(now()).toBe("refused");
    one.move("saved");
    expect(now()).toBeNull();
    expect(one.listeners.size).toBe(0);
  });

  test("forgets at once what the owner threw away, and stays forgotten", () => {
    const { made, now } = store();
    const one = saver();
    const following = follow(made, "a", one, kindOf);
    one.move("unsaved");
    following.forget();
    one.move("refused");
    following.release();
    expect(now()).toBeNull();
  });
});
