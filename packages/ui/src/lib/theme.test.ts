import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { readStoredTheme, resolveTheme, THEME_KEY, writeStoredTheme } from "./theme";

type Store = Pick<Storage, "getItem" | "setItem">;

function memoryStore(initial?: string): Store & { value: string | null } {
  const box = { value: initial ?? null };
  return {
    get value() {
      return box.value;
    },
    getItem: () => box.value,
    setItem: (_key, next) => {
      box.value = next;
    },
  };
}

const throwing: Store = {
  getItem: () => {
    throw new Error("denied");
  },
  setItem: () => {
    throw new Error("quota");
  },
};

describe("resolveTheme", () => {
  test("returns light only for the exact string light", () => {
    expect(resolveTheme("light")).toBe("light");
  });

  test("returns dark for absent, other or malformed values", () => {
    const inputs: unknown[] = [
      null,
      undefined,
      "dark",
      "LIGHT",
      "Light",
      " light",
      "light ",
      "",
      0,
      2,
      {},
      ["light"],
      { toString: () => "light" },
      true,
    ];
    for (const input of inputs) expect(resolveTheme(input)).toBe("dark");
  });

  test("never yields light for an arbitrary value other than the exact string", () => {
    fc.assert(
      fc.property(fc.anything(), (raw) => {
        expect(resolveTheme(raw)).toBe(raw === "light" ? "light" : "dark");
      }),
      { numRuns: 500 },
    );
    fc.assert(
      fc.property(fc.string(), (raw) => {
        expect(resolveTheme(raw)).toBe(raw === "light" ? "light" : "dark");
      }),
      { numRuns: 500 },
    );
  });
});

describe("readStoredTheme", () => {
  test("reads the stored light choice", () => {
    expect(readStoredTheme(memoryStore("light"))).toBe("light");
  });

  test("falls back to dark when absent or corrupt", () => {
    expect(readStoredTheme(memoryStore())).toBe("dark");
    expect(readStoredTheme(memoryStore("{garbage"))).toBe("dark");
  });

  test("falls back to dark when storage throws or is missing", () => {
    expect(readStoredTheme(throwing)).toBe("dark");
    expect(readStoredTheme(null)).toBe("dark");
    expect(readStoredTheme(undefined)).toBe("dark");
  });
});

describe("writeStoredTheme", () => {
  test("persists the choice under the theme key and reports true", () => {
    const seen: string[][] = [];
    const store: Store = { getItem: () => null, setItem: (k, v) => void seen.push([k, v]) };
    expect(writeStoredTheme(store, "light")).toBe(true);
    expect(writeStoredTheme(store, "dark")).toBe(true);
    expect(seen).toEqual([
      [THEME_KEY, "light"],
      [THEME_KEY, "dark"],
    ]);
  });

  test("swallows a storage failure and reports false", () => {
    expect(writeStoredTheme(throwing, "light")).toBe(false);
    expect(writeStoredTheme(null, "light")).toBe(false);
  });

  test("round-trips through a store", () => {
    const store = memoryStore();
    writeStoredTheme(store, "light");
    expect(readStoredTheme(store)).toBe("light");
  });
});

test("the storage key is arman.theme", () => {
  expect(THEME_KEY).toBe("arman.theme");
});
