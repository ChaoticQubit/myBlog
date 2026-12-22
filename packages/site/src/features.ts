import assert from "node:assert/strict";

export const FEATURE_IDS = [
  "writing",
  "unfinished",
  "projects",
  "shelf",
  "resume",
  "chat",
  "search",
  "contact",
  "contact_form",
  "rss",
  "stats",
  "comments",
  "newsletter",
] as const;

export type FeatureId = (typeof FEATURE_IDS)[number];
export type ConnectionId = "anthropic" | "email";
export type NavLink = { readonly label: string; readonly href: string };

export type Feature = {
  readonly id: FeatureId;
  readonly title: string;
  readonly description: string;
  readonly needs: readonly FeatureId[];
  /**
   * At least one of these must be on, on top of everything in `needs`.
   */
  readonly needsAny?: readonly FeatureId[];
  readonly connection?: ConnectionId;
  readonly nav?: NavLink;
  readonly routes: readonly string[];
};

export type Features = Readonly<Record<FeatureId, boolean>>;

export const FEATURES: { readonly [Id in FeatureId]: Feature & { readonly id: Id } } = {
  writing: {
    id: "writing",
    title: "Writing",
    description: "Articles, their index and their topic and year pages.",
    needs: [],
    nav: { label: "Writing", href: "/writing" },
    routes: ["/writing"],
  },
  unfinished: {
    id: "unfinished",
    title: "Unfinished",
    description: "Experiments and paused work shared before they are done.",
    needs: [],
    routes: ["/unfinished"],
  },
  projects: {
    id: "projects",
    title: "Projects",
    description: "A curated list of projects with a page for each.",
    needs: [],
    nav: { label: "Projects", href: "/projects" },
    routes: ["/projects"],
  },
  shelf: {
    id: "shelf",
    title: "Shelf",
    description: "Books, films and games you want to show.",
    needs: [],
    nav: { label: "Shelf", href: "/shelf" },
    routes: ["/shelf"],
  },
  resume: {
    id: "resume",
    title: "Résumé",
    description: "Roles, education, projects and skills, with an optional PDF.",
    needs: [],
    routes: ["/resume", "/resume.pdf"],
  },
  chat: {
    id: "chat",
    title: "Chat",
    description: "An AI guide that answers from what you published.",
    needs: [],
    connection: "anthropic",
    routes: ["/api/chat"],
  },
  search: {
    id: "search",
    title: "Search",
    description: "Search across the published pages.",
    needs: [],
    routes: ["/search", "/api/search"],
  },
  contact: {
    id: "contact",
    title: "Contact",
    description: "A page with the ways to reach you.",
    needs: [],
    routes: ["/contact"],
  },
  contact_form: {
    id: "contact_form",
    title: "Contact form",
    description: "Lets a visitor send you a message from the contact page.",
    needs: ["contact"],
    routes: ["/api/contact"],
  },
  rss: {
    id: "rss",
    title: "RSS feed",
    description: "A feed of published articles.",
    needs: ["writing"],
    routes: ["/feed.xml"],
  },
  stats: {
    id: "stats",
    title: "Visitor stats",
    description: "Counts page views without cookies.",
    needs: [],
    routes: ["/api/hit"],
  },
  comments: {
    id: "comments",
    title: "Comments",
    description: "Comments under articles and projects, shown after you approve them.",
    needs: [],
    needsAny: ["writing", "projects"],
    routes: ["/api/comments"],
  },
  newsletter: {
    id: "newsletter",
    title: "Newsletter",
    description: "Email subscriptions with a confirmation step.",
    needs: [],
    connection: "email",
    routes: ["/api/subscribe"],
  },
};

/**
 * What a fresh site starts with: no visitor write route and nothing that needs a key.
 */
export const DEFAULT_FEATURES: Features = {
  writing: true,
  unfinished: true,
  projects: true,
  shelf: true,
  resume: true,
  chat: false,
  search: true,
  contact: true,
  contact_form: false,
  rss: true,
  stats: false,
  comments: false,
  newsletter: false,
};

/**
 * Reads stored settings. Only `undefined`, a site with nothing stored, gives the
 * defaults. Otherwise a feature is on only if stored as `true`, a missing or
 * broken value is off, and unknown keys are ignored.
 */
export function parseFeatures(value: unknown): Features {
  if (value === undefined) return DEFAULT_FEATURES;
  const stored = typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
  return Object.fromEntries(
    FEATURE_IDS.map((id) => [
      id,
      Object.hasOwn(stored, id) && (stored as Record<string, unknown>)[id] === true,
    ]),
  ) as Features;
}

export function isOn(features: Features, id: FeatureId): boolean {
  assert.ok(Object.hasOwn(FEATURES, id), `unknown feature ${id}`);
  const { needs, needsAny } = FEATURES[id];
  return (
    features[id] &&
    needs.every((other) => isOn(features, other)) &&
    (needsAny === undefined || needsAny.some((other) => isOn(features, other)))
  );
}

/**
 * The primary menu: Home, the features that are on and have a link, then About.
 */
export function navFor(features: Features): readonly NavLink[] {
  const optional = FEATURE_IDS.flatMap((id) => {
    const { nav } = FEATURES[id];
    return nav !== undefined && isOn(features, id) ? [nav] : [];
  });
  return [{ label: "Home", href: "/" }, ...optional, { label: "About", href: "/about" }];
}

/**
 * The feature that owns a path, or undefined for a page every site has.
 */
export function featureOf(pathname: string): FeatureId | undefined {
  assert.ok(pathname.startsWith("/"), `pathname must start with /, got ${pathname}`);
  return FEATURE_IDS.find((id) =>
    FEATURES[id].routes.some((route) => pathname === route || pathname.startsWith(`${route}/`)),
  );
}
