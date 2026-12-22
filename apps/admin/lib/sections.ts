import { type FeatureId, type Features, isOn } from "@myblog/site/features";
import { parseSiteFeatures, parseSiteIdentity, SITE_KEYS } from "@myblog/site/settings";
import type { OwnerDb } from "@myblog/site/working";
import type { Brand, IconName, MenuGroup } from "@myblog/ui/admin/AdminFrame";

const GROUPS = ["Content", "Site"] as const;

export type Section = {
  slug: string;
  label: string;
  description: string;
  group: (typeof GROUPS)[number];
  icon: IconName;
  feature?: FeatureId;
};

export type FrameState = { database: "up" | "down"; features: Features | null };

export const SECTIONS: readonly Section[] = [
  {
    slug: "writing",
    group: "Content",
    icon: "writing",
    feature: "writing",
    label: "Writing",
    description:
      "Write, edit and publish essays. Shows on the public Writing page and the home page.",
  },
  {
    slug: "projects",
    group: "Content",
    icon: "projects",
    feature: "projects",
    label: "Projects",
    description:
      "Choose which of your GitHub repositories appear as projects, and in what order. Shows on the public Projects page, and on the home page when marked Featured.",
  },
  {
    slug: "shelf",
    group: "Content",
    icon: "shelf",
    feature: "shelf",
    label: "Shelf",
    description:
      "The books, films and other things you are reading or watching. Shows on the public Shelf page and the home page.",
  },
  {
    slug: "profile",
    group: "Site",
    icon: "about",
    label: "Profile",
    description:
      "Your name, bios, handles and contact links. Shows on the public home, About and Contact pages.",
  },
  {
    slug: "resume",
    group: "Site",
    icon: "cv",
    feature: "resume",
    label: "Résumé",
    description:
      "Upload the PDF résumé and choose which version is public. Shows on the public Résumé page.",
  },
  {
    slug: "design",
    group: "Site",
    icon: "design",
    label: "Design",
    description: "The template, its accent colour and whether the site opens dark or light.",
  },
  {
    slug: "settings",
    group: "Site",
    icon: "settings",
    label: "Settings",
    description: "What the site shows, and its name, address and language.",
  },
  {
    slug: "unfinished",
    group: "Content",
    icon: "notes",
    feature: "unfinished",
    label: "Unfinished",
    description:
      "Experiments and ideas that are not done yet. Shows on the public Unfinished page.",
  },
  {
    slug: "persona",
    group: "Content",
    icon: "chat",
    feature: "chat",
    label: "Persona",
    description:
      "The voice and approved facts the public chat answers from. Shows in the site chat.",
  },
  {
    slug: "health",
    group: "Site",
    icon: "stats",
    label: "Health",
    description: "A checklist of what is set up and what is missing. Not shown on the public site.",
  },
];

export function findSection(slug: string): Section | undefined {
  return SECTIONS.find((section) => section.slug === slug);
}

/**
 * The side menu: the start page, then every section under its group. A section whose feature
 * is off stays listed and is marked. With unknown features nothing is marked.
 */
export function menuFor(features: Features | null): MenuGroup[] {
  return [
    { items: [{ href: "/", label: "Overview", icon: "home" }] },
    ...GROUPS.map((label) => ({
      label,
      items: SECTIONS.filter((section) => section.group === label).map((section) => ({
        href: `/${section.slug}`,
        label: section.label,
        icon: section.icon,
        off: features !== null && section.feature !== undefined && !isOn(features, section.feature),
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
