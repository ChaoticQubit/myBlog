import { invariant } from "../lib/invariant";

export type SaveKind =
  "saved" | "unsaved" | "saving" | "retrying" | "field" | "lost" | "refused" | "conflict";

const RANK: Readonly<Record<SaveKind, number>> = {
  saved: 0,
  unsaved: 1,
  saving: 2,
  retrying: 3,
  field: 4,
  lost: 5,
  refused: 6,
  conflict: 7,
};

const WORDS: Readonly<Record<Exclude<SaveKind, "saved">, string>> = {
  unsaved: "Unsaved changes",
  saving: "Saving",
  retrying: "Connection lost. Trying again.",
  field: "Not saved. Fix the marked fields.",
  lost: "Not saved. Connection lost.",
  refused: "Not saved. The dashboard refused it.",
  conflict: "Not saved. Changed elsewhere.",
};

export const isTrouble = (kind: SaveKind): boolean => RANK[kind] >= RANK.retrying;

export function saveWords(kind: SaveKind, waiting: number | null): string {
  if (kind !== "saved") return WORDS[kind];
  return waiting === 0 ? "Everything is live" : "All edits saved";
}

export type Saves = {
  readonly kind: SaveKind | null;
  readonly said: string;
  readonly drawers: number;
};

const NOTHING: Saves = { kind: null, said: "", drawers: 0 };

function announcement(before: SaveKind | null, after: SaveKind | null): string {
  if (after === null) return "";
  if (isTrouble(after)) return WORDS[after as Exclude<SaveKind, "saved">];
  return after === "saved" && before !== null ? saveWords(after, null) : "";
}

/**
 * Everything on a page that saves, told as one state: the worst of them. `said` is what a screen
 * reader should hear, and changes only when there is an outcome to tell.
 */
export function createSaveStore() {
  const sources = new Map<string, SaveKind>();
  const listeners = new Set<() => void>();
  let saves = NOTHING;

  const worst = (): SaveKind | null => {
    let found: SaveKind | null = null;
    for (const kind of sources.values()) {
      if (found === null || RANK[kind] > RANK[found]) found = kind;
    }
    return found;
  };
  const publish = (next: Saves) => {
    saves = next;
    for (const listener of listeners) listener();
  };
  const change = (run: () => void, quiet: boolean) => {
    const before = saves.kind;
    run();
    const kind = worst();
    if (kind === before) return;
    publish({ ...saves, kind, said: quiet ? "" : announcement(before, kind) });
  };

  return {
    get: () => saves,
    none: () => NOTHING,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    report: (key: string, kind: SaveKind, { quiet = false } = {}) =>
      change(() => sources.set(key, kind), quiet),
    forget: (key: string) => change(() => sources.delete(key), true),
    hold: () => {
      publish({ ...saves, drawers: saves.drawers + 1, said: "" });
      let held = true;
      return () => {
        invariant(held, "there is no drawer left to close");
        held = false;
        publish({ ...saves, drawers: saves.drawers - 1, said: "" });
      };
    },
  };
}

export type SaveStore = ReturnType<typeof createSaveStore>;

/**
 * Reports one saver into the store. A saver that is let go stays until what it holds is stored,
 * unless the owner threw it away.
 */
export function follow<S>(
  store: SaveStore,
  key: string,
  saver: { get: () => S; subscribe: (listener: () => void) => () => void },
  kindOf: (state: S) => SaveKind,
) {
  let released = false;
  let done = false;
  const forget = () => {
    done = true;
    stop();
    store.forget(key);
  };
  const tell = () => {
    if (done) return;
    const kind = kindOf(saver.get());
    if (released && kind === "saved") forget();
    else store.report(key, kind);
  };
  const stop = saver.subscribe(tell);
  tell();
  return {
    release: () => {
      released = true;
      tell();
    },
    forget,
  };
}

export const pageSaves = createSaveStore();
