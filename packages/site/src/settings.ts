import type { Problem } from "@myblog/blocks/parse";
import { DEFAULT_FEATURES, type Features } from "./features";
import type { ItemData } from "./kinds";
import { parseItem } from "./parse";

type Site = ItemData["site"];
export type SiteIdentity = Pick<Site, "name" | "origin" | "language" | "chatOpener">;
export type SiteDesign = Pick<Site, "templateId" | "accent" | "colorMode">;
export type Parsed<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly problems: readonly Problem[] };

export const SITE_KEYS = {
  identity: "site_identity",
  design: "site_design",
  features: "site_features",
} as const;

export const DEFAULT_SITE_IDENTITY: SiteIdentity = {
  name: "My site",
  origin: "http://localhost:3000",
  language: "en",
  chatOpener: "Ask me about anything published here.",
};

export const DEFAULT_SITE_DESIGN: SiteDesign = {
  templateId: "margin-notes",
  accent: "#f19a7e",
  colorMode: "dark",
};

const BASE: Site = {
  ...DEFAULT_SITE_IDENTITY,
  ...DEFAULT_SITE_DESIGN,
  features: DEFAULT_FEATURES,
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const notAnObject = { ok: false, problems: [{ path: "", reason: "must be an object" }] } as const;

/**
 * Reads one stored row of site fields. Nothing stored, or a field left out, takes the default.
 */
function concern<T extends Partial<Site>>(defaults: T): (stored: unknown) => Parsed<T> {
  return (stored) => {
    if (stored === undefined) return { ok: true, data: defaults };
    if (!isObject(stored)) return notAnObject;
    const unknown = Object.keys(stored).filter((key) => !Object.hasOwn(defaults, key));
    if (unknown.length > 0) {
      const problems = unknown.map((key) => ({
        path: key.slice(0, 40),
        reason: "is an unknown key",
      }));
      return { ok: false, problems };
    }
    const site = parseItem("site", { ...BASE, ...stored });
    if (!site.ok) return site;
    const picked = Object.keys(defaults).map((key) => [key, site.data[key as keyof Site]]);
    return { ok: true, data: Object.fromEntries(picked) as T };
  };
}

export const parseSiteIdentity = concern(DEFAULT_SITE_IDENTITY);
export const parseSiteDesign = concern(DEFAULT_SITE_DESIGN);

export function parseSiteFeatures(stored: unknown): Parsed<Features> {
  if (stored === undefined) return { ok: true, data: DEFAULT_FEATURES };
  if (!isObject(stored)) return notAnObject;
  const site = parseItem("site", { ...BASE, features: stored });
  return site.ok ? { ok: true, data: site.data.features } : site;
}
