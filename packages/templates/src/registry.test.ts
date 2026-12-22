import { describe, expect, test } from "bun:test";
import {
  accentCss,
  activeTemplateId,
  DEFAULT_TEMPLATE_ID,
  TEMPLATES,
  templateInfo,
} from "./registry";

const known = TEMPLATES.map((entry) => entry.id);

describe("the registry", () => {
  test("holds unique ids, the default among them", () => {
    expect(new Set(known).size).toBe(known.length);
    expect(known).toContain(DEFAULT_TEMPLATE_ID);
  });

  test("offers accents as named pairs of #rrggbb, each name and dark value once", () => {
    for (const { accents = [] } of TEMPLATES) {
      for (const { name, dark, light } of accents) {
        expect(name).not.toBe("");
        expect(dark).toMatch(/^#[0-9a-f]{6}$/);
        expect(light).toMatch(/^#[0-9a-f]{6}$/);
      }
      expect(new Set(accents.map((accent) => accent.name)).size).toBe(accents.length);
      expect(new Set(accents.map((accent) => accent.dark)).size).toBe(accents.length);
    }
  });

  test("offers five margin-notes accents, today's pair first", () => {
    const accents = templateInfo("margin-notes").accents ?? [];
    expect(accents).toHaveLength(5);
    expect(accents[0]).toMatchObject({ dark: "#f19a7e", light: "#a33923" });
  });

  test("keeps the owner from picking the fixture", () => {
    expect(TEMPLATES.find((entry) => entry.id === "fixture")?.pickable).toBe(false);
  });

  test("imports no template code or style", async () => {
    const source = await Bun.file(new URL("./registry.ts", import.meta.url)).text();
    expect(source).not.toMatch(/\bimport\b|\brequire\b/);
  });
});

describe("activeTemplateId", () => {
  test("falls back to the default", () => {
    expect(activeTemplateId(undefined, {})).toBe(DEFAULT_TEMPLATE_ID);
    expect(activeTemplateId("", { MYBLOG_TEMPLATE: "" })).toBe(DEFAULT_TEMPLATE_ID);
  });

  test("takes the chosen value", () => {
    expect(activeTemplateId("fixture", {})).toBe("fixture");
  });

  test("lets MYBLOG_TEMPLATE override the chosen value", () => {
    expect(activeTemplateId("gone", { MYBLOG_TEMPLATE: "fixture" })).toBe("fixture");
    expect(() => activeTemplateId("fixture", { MYBLOG_TEMPLATE: "gone" })).toThrow("gone");
  });

  test("stops on an unknown id and lists the known ones", () => {
    expect(() => activeTemplateId("../site", {})).toThrow(
      `unknown template "../site"; known templates: ${known.join(", ")}`,
    );
  });
});

describe("accentCss", () => {
  const accents = templateInfo("margin-notes").accents ?? [];
  const css = (dark: string, light: string) =>
    `:root{--accent-dark:${dark};--accent-light:${light}}\n`;
  const first = css("#f19a7e", "#a33923");

  test("writes the pair whose dark value is stored, and nothing else", () => {
    for (const { dark, light } of accents) {
      expect(accentCss("margin-notes", dark)).toBe(css(dark, light));
      expect(accentCss("margin-notes", dark.toUpperCase())).toBe(css(dark, light));
    }
  });

  test.each([
    "#123456",
    "#a33923",
    "",
    "red",
    "#f19a7e;}body{display:none}",
    '#f19a7e}@import "https://example.com/x.css";',
    "</style><script>alert(1)</script>",
  ])("gives the first pair for %p", (stored) => {
    expect(accentCss("margin-notes", stored)).toBe(first);
  });

  test("writes nothing for a template without accents", () => {
    expect(accentCss("fixture", "#f19a7e")).toBe("");
  });

  test("stops on an unknown template", () => {
    expect(() => accentCss("gone", "#f19a7e")).toThrow('unknown template "gone"');
  });
});
