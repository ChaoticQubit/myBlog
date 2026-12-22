import { describe, expect, test } from "bun:test";
import {
  DEFAULT_FEATURES,
  FEATURE_IDS,
  FEATURES,
  type FeatureId,
  type Features,
  featureOf,
  isOn,
  navFor,
  parseFeatures,
} from "./features";

const all = (on: boolean): Features =>
  Object.fromEntries(FEATURE_IDS.map((id) => [id, on])) as Features;

const without = (...off: FeatureId[]): Features => ({
  ...all(true),
  ...Object.fromEntries(off.map((id) => [id, false])),
});

describe("dependencies", () => {
  test("a feature is on when it and what it needs are on", () => {
    for (const id of FEATURE_IDS) expect(isOn(all(true), id)).toBe(true);
  });

  test("turning off a dependency turns off the dependant", () => {
    expect(isOn(without("contact"), "contact_form")).toBe(false);
    expect(isOn(without("writing"), "rss")).toBe(false);
  });

  test("comments need articles or projects, not both", () => {
    expect(isOn(without("writing"), "comments")).toBe(true);
    expect(isOn(without("projects"), "comments")).toBe(true);
    expect(isOn(without("writing", "projects"), "comments")).toBe(false);
  });

  test("an id outside the registry is a programming error", () => {
    expect(() => isOn(all(true), "toString" as FeatureId)).toThrow("unknown feature");
  });
});

describe("registry", () => {
  test("every entry is described and filed under its own id", () => {
    expect(Object.keys(FEATURES)).toEqual([...FEATURE_IDS]);
    for (const id of FEATURE_IDS) {
      expect(FEATURES[id].id).toBe(id);
      expect(FEATURES[id].title).not.toBe("");
      expect(FEATURES[id].description).not.toBe("");
    }
  });

  test("every route belongs to exactly one feature", () => {
    for (const id of FEATURE_IDS) {
      for (const route of FEATURES[id].routes) {
        const owners = FEATURE_IDS.filter((other) => FEATURES[other].routes.includes(route));
        expect(owners).toEqual([id]);
        expect(featureOf(route)).toBe(id);
        expect(featureOf(`${route}/child`)).toBe(id);
      }
    }
  });

  test("every nav link belongs to exactly one feature, under its own routes", () => {
    const hrefs = FEATURE_IDS.flatMap((id) => FEATURES[id].nav?.href ?? []);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    for (const id of FEATURE_IDS) {
      const nav = FEATURES[id].nav;
      if (nav !== undefined) expect(featureOf(nav.href)).toBe(id);
    }
  });

  test("a path that only shares a prefix belongs to no feature", () => {
    for (const path of ["/", "/about", "/privacy", "/writingx", "/searching", "/api"]) {
      expect(featureOf(path)).toBeUndefined();
    }
  });

  test("a relative path is a programming error", () => {
    expect(() => featureOf("writing")).toThrow("must start with /");
  });
});

describe("navFor", () => {
  test("gives today's menu when everything is on", () => {
    expect(navFor(all(true)).map((link) => link.label)).toEqual([
      "Home",
      "Writing",
      "Projects",
      "Shelf",
      "About",
    ]);
  });

  test("drops the links of features that are off", () => {
    expect(navFor(all(false))).toEqual([
      { label: "Home", href: "/" },
      { label: "About", href: "/about" },
    ]);
  });
});

describe("parseFeatures", () => {
  test("a site with nothing stored gets the default set", () => {
    expect(parseFeatures(undefined)).toEqual(DEFAULT_FEATURES);
  });

  test("the default set opens no visitor write route and needs no key", () => {
    for (const id of ["contact_form", "stats", "comments", "newsletter", "chat"] as const) {
      expect(DEFAULT_FEATURES[id]).toBe(false);
    }
    for (const id of FEATURE_IDS) {
      if (DEFAULT_FEATURES[id]) expect(FEATURES[id].connection).toBeUndefined();
    }
  });

  test("a feature the stored value does not name is off", () => {
    expect(parseFeatures({ writing: true })).toEqual({ ...all(false), writing: true });
  });

  test("an unknown key is ignored", () => {
    const parsed = parseFeatures({ writing: true, teleport: true });
    expect(parsed).toEqual({ ...all(false), writing: true });
    expect(Object.keys(parsed)).toEqual([...FEATURE_IDS]);
  });

  test("anything but true is off, and a broken value is never the default", () => {
    for (const value of [null, 0, "all", [true], true]) {
      expect(parseFeatures(value)).toEqual(all(false));
    }
    expect(parseFeatures({ writing: "true", search: 1 })).toEqual(all(false));
    expect(parseFeatures(Object.create({ writing: true }))).toEqual(all(false));
  });
});
