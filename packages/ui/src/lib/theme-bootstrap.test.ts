import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { THEME_BOOTSTRAP_CSP_SOURCE, THEME_BOOTSTRAP_SCRIPT } from "./theme-bootstrap";

type Root = { dataset: Record<string, string>; style: Record<string, string> };

function run(
  storage: "absent" | "throws" | { getItem: () => unknown },
  siteDefault?: string,
): Root {
  const dataset: Record<string, string> = siteDefault ? { defaultTheme: siteDefault } : {};
  const root: Root = { dataset, style: {} };
  const sandbox: Record<string, unknown> = { document: { documentElement: root } };
  if (storage === "throws") {
    Object.defineProperty(sandbox, "localStorage", {
      get() {
        throw new Error("SecurityError");
      },
    });
  } else if (storage !== "absent") {
    sandbox.localStorage = storage;
  }
  runInNewContext(THEME_BOOTSTRAP_SCRIPT, sandbox);
  return root;
}

const stored = (value: unknown) => ({ getItem: () => value });

describe("theme bootstrap script", () => {
  test("restores a stored light choice", () => {
    const root = run(stored("light"));
    expect(root.dataset.theme).toBe("light");
    expect(root.style.colorScheme).toBe("light");
  });

  test("defaults to dark when nothing is stored", () => {
    const root = run(stored(null));
    expect(root.dataset.theme).toBe("dark");
    expect(root.style.colorScheme).toBe("dark");
  });

  test("keeps a stored dark choice dark", () => {
    expect(run(stored("dark")).dataset.theme).toBe("dark");
  });

  test("treats garbage as dark", () => {
    for (const value of ["LIGHT", " light", "light ", "{bad", "", 2, {}]) {
      const root = run(stored(value));
      expect(root.dataset.theme).toBe("dark");
      expect(root.style.colorScheme).toBe("dark");
    }
  });

  test("falls back to dark when getItem throws", () => {
    const root = run({
      getItem: () => {
        throw new Error("denied");
      },
    });
    expect(root.dataset.theme).toBe("dark");
    expect(root.style.colorScheme).toBe("dark");
  });

  test("falls back to dark when localStorage access throws", () => {
    const root = run("throws");
    expect(root.dataset.theme).toBe("dark");
    expect(root.style.colorScheme).toBe("dark");
  });

  test("falls back to dark when localStorage is absent", () => {
    expect(run("absent").dataset.theme).toBe("dark");
  });

  test("reads the arman.theme key", () => {
    const keys: string[] = [];
    run({
      getItem: (key?: unknown) => {
        keys.push(String(key));
        return null;
      },
    } as { getItem: () => unknown });
    expect(keys).toEqual(["arman.theme"]);
  });
});

describe("theme bootstrap with a site default", () => {
  test.each([
    ["nothing is stored", stored(null)],
    ["the stored value is garbage", stored("LIGHT")],
    ["localStorage access throws", "throws" as const],
    ["localStorage is absent", "absent" as const],
    [
      "getItem throws",
      {
        getItem: () => {
          throw new Error("denied");
        },
      },
    ],
  ])("opens light on a light site when %s", (_, storage) => {
    const root = run(storage, "light");
    expect(root.dataset.theme).toBe("light");
    expect(root.style.colorScheme).toBe("light");
  });

  test("lets a stored dark choice beat a light default", () => {
    expect(run(stored("dark"), "light").dataset.theme).toBe("dark");
  });

  test("lets a stored light choice beat a dark default", () => {
    expect(run(stored("light"), "dark").dataset.theme).toBe("light");
  });

  test.each(["dark", "LIGHT", "sepia"])("opens dark for the default %p", (siteDefault) => {
    expect(run(stored(null), siteDefault).dataset.theme).toBe("dark");
  });
});

describe("theme bootstrap CSP source", () => {
  test("is the sha256 of the exact script text", () => {
    const digest = createHash("sha256").update(THEME_BOOTSTRAP_SCRIPT, "utf8").digest("base64");
    expect(THEME_BOOTSTRAP_CSP_SOURCE).toBe(`'sha256-${digest}'`);
  });

  test("has the CSP source shape", () => {
    expect(THEME_BOOTSTRAP_CSP_SOURCE).toMatch(/^'sha256-[A-Za-z0-9+/]{43}='$/);
  });

  test("script is small and has no template placeholders", () => {
    expect(THEME_BOOTSTRAP_SCRIPT.length).toBeLessThan(400);
    expect(THEME_BOOTSTRAP_SCRIPT).not.toContain("${");
  });
});
