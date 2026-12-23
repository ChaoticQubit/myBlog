import { type FeatureId, type Features, isOn } from "@myblog/site/features";
import { parseSiteFeatures, parseSiteIdentity, SITE_KEYS } from "@myblog/site/settings";
import type { OwnerDb } from "@myblog/site/working";
import type { Brand, IconName, MenuGroup } from "@myblog/ui/admin/AdminFrame";

const GROUPS = ["Content", "Site"] as const;

export type Section = {
  slug: string;
  label: string;
  group: (typeof GROUPS)[number];
  icon: IconName;
  feature?: FeatureId;
  /** The screen is not finished, so the menu leaves it out while the feature is off. */
  hiddenWhenOff?: true;
};

export type FrameState = { database: "up" | "down"; features: Features | null };

export const SECTIONS: readonly Section[] = [
  {
    slug: "writing",
    group: "Content",
    icon: "writing",
    feature: "writing",
    label: "Writing",
  },
  {
    slug: "projects",
    group: "Content",
    icon: "projects",
    feature: "projects",
    label: "Projects",
  },
  {
    slug: "shelf",
    group: "Content",
    icon: "shelf",
    feature: "shelf",
    label: "Shelf",
  },
  {
    slug: "images",
    group: "Content",
    icon: "images",
    label: "Images",
  },
  {
    slug: "about",
    group: "Site",
    icon: "about",
    label: "About you",
  },
  {
    slug: "design",
    group: "Site",
    icon: "design",
    label: "Design",
  },
  {
    slug: "settings",
    group: "Site",
    icon: "settings",
    label: "Settings",
  },
  {
    slug: "unfinished",
    group: "Content",
    icon: "notes",
    feature: "unfinished",
    label: "Unfinished",
    hiddenWhenOff: true,
  },
  {
    slug: "persona",
    group: "Content",
    icon: "chat",
    feature: "chat",
    label: "Persona",
    hiddenWhenOff: true,
  },
  {
    slug: "health",
    group: "Site",
    icon: "stats",
    label: "Health",
  },
];

export function findSection(slug: string): Section | undefined {
  return SECTIONS.find((section) => section.slug === slug);
}

/**
 * The side menu: the start page, then every section under its group. A section whose feature
 * is off stays listed and is marked, unless its screen is not finished and is left out until
 * then. With unknown features every section is listed and none is marked.
 */
export function menuFor(features: Features | null): MenuGroup[] {
  const off = ({ feature }: Section) =>
    features !== null && feature !== undefined && !isOn(features, feature);
  return [
    { items: [{ href: "/", label: "Overview", icon: "home" }] },
    ...GROUPS.map((label) => ({
      label,
      items: SECTIONS.filter(
        (section) => section.group === label && !(section.hiddenWhenOff && off(section)),
      ).map((section) => ({
        href: `/${section.slug}`,
        label: section.label,
        icon: section.icon,
        off: off(section),
      })),
    })),
  ];
}

async function storedFeatures(open: () => OwnerDb): Promise<Features | null> {
  const rows = await open().sql<{ value: unknown }[]>`
    select value from settings where key = ${SITE_KEYS.features}`;
  const parsed = parseSiteFeatures(rows[0]?.value);
  return parsed.ok ? parsed.data : null;
}

/**
 * One query answers both questions of the frame: whether the database answers, and which
 * features are on. A query that fails or takes too long is a database that does not answer.
 */
export async function readFrameState(open: () => OwnerDb, timeoutMs = 3000): Promise<FrameState> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("the database did not answer in time")), timeoutMs);
  });
  try {
    return { database: "up", features: await Promise.race([storedFeatures(open), late]) };
  } catch {
    return { database: "down", features: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The site's name and address from the working settings, for the block above the menu.
 * Null when they cannot be read, and the frame then names itself.
 */
export async function readBrand(open: () => OwnerDb): Promise<Brand | null> {
  try {
    const rows = await open().sql<{ value: unknown }[]>`
      select value from settings where key = ${SITE_KEYS.identity}`;
    const parsed = parseSiteIdentity(rows[0]?.value);
    if (!parsed.ok) return null;
    return { name: parsed.data.name, address: new URL(parsed.data.origin).host };
  } catch {
    return null;
  }
}
