import { describe, expect, test } from "bun:test";
import { activeTemplateId, DEFAULT_TEMPLATE_ID, TEMPLATES } from "./registry";

const known = TEMPLATES.map((entry) => entry.id);

describe("the registry", () => {
  test("holds unique ids, the default among them", () => {
    expect(new Set(known).size).toBe(known.length);
    expect(known).toContain(DEFAULT_TEMPLATE_ID);
  });

  test("offers accents only as #rrggbb", () => {
    for (const entry of TEMPLATES) {
      for (const accent of entry.accents ?? []) expect(accent).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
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
