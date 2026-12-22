import { describe, expect, test } from "bun:test";
import { DEFAULT_FEATURES } from "@myblog/site/features";
import type { Snapshot } from "@myblog/site/kinds";
import { DEFAULT_SITE_DESIGN, DEFAULT_SITE_IDENTITY, SITE_KEYS } from "@myblog/site/settings";
import type { TemplateInfo } from "@myblog/templates/registry";
import {
  DesignForm,
  featureNote,
  languageChoice,
  withTemplate,
} from "@myblog/ui/admin/SettingsScreens";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { designChoices, featureRows, readParts } from "./settings.ts";

const TEMPLATES: readonly TemplateInfo[] = [
  {
    id: "margin-notes",
    title: "Margin Notes",
    description: "A notebook.",
    pickable: false,
    accents: [
      { name: "Terracotta", dark: "#f19a7e", light: "#a33923" },
      { name: "Moss", dark: "#a9c181", light: "#4c6222" },
    ],
  },
  {
    id: "plain",
    title: "Plain page",
    description: "One column.",
    pickable: true,
    accents: [
      { name: "Ink", dark: "#92b8da", light: "#285a82" },
      { name: "Moss", dark: "#a9c181", light: "#4c6222" },
    ],
  },
  { id: "bare", title: "Bare", description: "No colours.", pickable: true },
  { id: "hidden", title: "Hidden", description: "Never offered.", pickable: false },
];

const row = (key: string, value: unknown, version = "v1", visible = true) => ({
  key,
  value,
  version,
  public: visible,
});

describe("readParts", () => {
  test("a missing row takes the defaults and has no version", () => {
    const parts = readParts([], TEMPLATES);
    expect(parts.features).toEqual({
      kind: "ok",
      version: null,
      data: DEFAULT_FEATURES,
      hidden: false,
    });
    expect(parts.identity).toMatchObject({ kind: "ok", data: DEFAULT_SITE_IDENTITY });
    expect(parts.design).toMatchObject({ kind: "ok", data: DEFAULT_SITE_DESIGN });
  });

  test("a broken row names the broken part and leaves the others alone", () => {
    const parts = readParts(
      [
        row(SITE_KEYS.identity, { name: "Sample", origin: "not an address" }, "v7"),
        row(SITE_KEYS.features, { writing: "yes" }),
      ],
      TEMPLATES,
    );
    expect(parts.identity).toEqual({
      kind: "broken",
      version: "v7",
      problems: ["Site address: Write it like https://example.com, with nothing after the name."],
      defaults: DEFAULT_SITE_IDENTITY,
    });
    expect(parts.features).toMatchObject({
      kind: "broken",
      problems: ["Feature switches: Each one must be on or off."],
    });
    expect(parts.design.kind).toBe("ok");
  });

  test("a stored key nobody knows is named", () => {
    const parts = readParts([row(SITE_KEYS.design, { layout: "wide" })], TEMPLATES);
    expect(parts.design).toMatchObject({
      kind: "broken",
      problems: ["It holds a setting that is not known: layout."],
    });
  });

  test("a stored template that is not installed is a broken part, not an error", () => {
    const parts = readParts([row(SITE_KEYS.design, { templateId: "gone" })], TEMPLATES);
    expect(parts.design).toMatchObject({
      kind: "broken",
      problems: ["Template: The stored one is not installed."],
    });
  });

  test("a private row keeps its values and is marked as hidden from visitors", () => {
    const parts = readParts([row(SITE_KEYS.features, { shelf: true }, "v2", false)], TEMPLATES);
    expect(parts.features).toMatchObject({ kind: "ok", version: "v2", hidden: true });
  });
});

describe("assertions", () => {
  test("a part with no stored row cannot be broken", () => {
    expect(() => readParts([], [])).toThrow("only a stored row can be broken");
  });

  test("the design form refuses a template it was not offered", () => {
    const form = createElement(DesignForm, {
      choices: [],
      values: DEFAULT_SITE_DESIGN,
      version: null,
      hidden: false,
    });
    expect(() => renderToString(form)).toThrow("the template in use is not offered");
  });
});

describe("featureRows", () => {
  const snapshot = (kind: Snapshot["kind"], data: object = {}) =>
    ({ kind, id: kind, data }) as Snapshot;

  test("lists every feature of the registry with its words and needs", () => {
    const rows = featureRows([]);
    expect(rows).toHaveLength(13);
    expect(rows.find((each) => each.id === "comments")).toMatchObject({
      title: "Comments",
      needs: [],
      needsAny: ["writing", "projects"],
    });
  });

  test("names and orders the switches as the mockup does, the rest after them", () => {
    expect(featureRows([]).map((each) => each.title)).toEqual([
      "Writing",
      "Unfinished notes",
      "Projects",
      "Shelf",
      "Résumé",
      "Ask me chat",
      "Search",
      "Contact page",
      "RSS feed",
      "Visitor stats",
      "Contact form",
      "Comments",
      "Newsletter",
    ]);
  });

  test("marks the pages with nothing to show", () => {
    const rows = featureRows([
      snapshot("article", { state: "withdrawn" }),
      snapshot("project"),
      snapshot("resume_pdf"),
    ]);
    const empty = rows.filter((each) => each.empty).map((each) => each.id);
    expect(empty).toEqual(["writing", "unfinished", "shelf", "contact"]);
  });

  test("a published article fills Writing", () => {
    const rows = featureRows([snapshot("article", { state: "published" })]);
    expect(rows.find((each) => each.id === "writing")?.empty).toBe(false);
  });
});

describe("featureNote", () => {
  const rows = featureRows([]);
  const note = (id: string, on: Partial<typeof DEFAULT_FEATURES>) => {
    const found = rows.find((each) => each.id === id);
    if (!found) throw new Error(id);
    return featureNote(found, rows, { ...DEFAULT_FEATURES, ...on });
  };

  test("says which feature is missing", () => {
    expect(note("rss", { writing: false })).toBe(
      "Needs Writing, which is off. Visitors will not get it.",
    );
    expect(note("comments", { writing: false, projects: false, comments: false })).toBe(
      "Needs Writing or Projects, which are off.",
    );
    expect(note("comments", { writing: false, comments: true })).toBeNull();
  });

  test("says that an empty page stays empty only while it is on", () => {
    expect(note("shelf", { shelf: true })).toBe("Nothing to show yet, so its page will be empty.");
    expect(note("shelf", { shelf: false })).toBeNull();
  });

  test("throws when a need names no listed feature", () => {
    const found = rows.find((each) => each.id === "rss");
    if (!found) throw new Error("rss");
    expect(() => featureNote(found, [found], { ...DEFAULT_FEATURES })).toThrow(
      "a feature needs one that is not listed",
    );
  });
});

describe("designChoices and withTemplate", () => {
  const ids = (current: string) => designChoices(TEMPLATES, current).map((each) => each.id);
  const choice = (id: string) => {
    const found = designChoices(TEMPLATES, id).find((each) => each.id === id);
    if (!found) throw new Error(id);
    return found;
  };
  const design = { templateId: "margin-notes", accent: "#a9c181", colorMode: "dark" as const };

  test("offers the pickable templates and always the one in use", () => {
    expect(ids("margin-notes")).toEqual(["margin-notes", "plain", "bare"]);
    expect(ids("plain")).toEqual(["plain", "bare"]);
  });

  test("refuses a template in use that the registry does not have", () => {
    expect(() => designChoices(TEMPLATES, "gone")).toThrow("not in the registry");
  });

  test("keeps the accent when the chosen template has it", () => {
    expect(withTemplate(design, choice("margin-notes"), choice("plain"))).toEqual({
      design: { ...design, templateId: "plain" },
      note: null,
    });
  });

  test("takes the first accent and says so when the template does not have it", () => {
    const terracotta = { ...design, accent: "#f19a7e" };
    expect(withTemplate(terracotta, choice("margin-notes"), choice("plain"))).toEqual({
      design: { templateId: "plain", accent: "#92b8da", colorMode: "dark" },
      note: "Plain page has no Terracotta, so it uses Ink.",
    });
  });

  test("a template without accents keeps the stored colour and says it has its own", () => {
    expect(withTemplate(design, choice("margin-notes"), choice("bare"))).toEqual({
      design: { ...design, templateId: "bare" },
      note: "Bare has its own colours, so the accent is not used.",
    });
  });
});

describe("languageChoice", () => {
  test("a common tag is picked from the list and any other one is typed", () => {
    expect(languageChoice("pt-BR")).toBe("pt-BR");
    expect(languageChoice("nl")).toBe("other");
  });
});
