import type { PageData, SiteFrame } from "../pages";
import { DEFAULT_SITE_DESIGN, DEFAULT_SITE_IDENTITY } from "../settings";

/** The frame of a site that has no release yet. */
export const unreleasedFrame = (): SiteFrame => ({
  name: DEFAULT_SITE_IDENTITY.name,
  language: DEFAULT_SITE_IDENTITY.language,
  accent: DEFAULT_SITE_DESIGN.accent,
  colorMode: DEFAULT_SITE_DESIGN.colorMode,
  nav: [],
  widgets: { search: false, newsletter: false, stats: false },
});

export const UNRELEASED_HOME: PageData["home"] = {
  name: DEFAULT_SITE_IDENTITY.name,
  bio: "Nothing has been published here yet.",
  links: {},
  articles: [],
  projects: [],
  now: {},
};
