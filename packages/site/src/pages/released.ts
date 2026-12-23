import type { Live } from "../diff";
import { assetsOf, blobsOf } from "../diff";
import { type FeatureId, isOn } from "../features";
import type { ItemData, ItemKind } from "../kinds";
import type { SiteData } from "../site-data";

/**
 * The feature whose content an item is, or `never` for what only the chat reads, straight from
 * the database, so no page needs it in the build.
 */
const OWNER: Readonly<Record<ItemKind, FeatureId | "every page" | "never">> = {
  article: "writing",
  unfinished: "unfinished",
  project: "projects",
  shelf: "shelf",
  resume: "resume",
  resume_pdf: "resume",
  contact: "contact",
  fact: "never",
  voice: "never",
  profile: "every page",
  page: "every page",
  asset: "every page",
  site: "every page",
};

/** An item without the parts of it that belong to a feature that is off. */
function withoutParts(item: Live, on: (feature: FeatureId) => boolean): Live {
  if (item.kind === "article" && item.data.state === "published") {
    const { book, film, game, ...session } = item.data.session;
    return {
      ...item,
      data: {
        ...item.data,
        session: on("shelf") ? item.data.session : session,
        projects: on("projects") ? item.data.projects : [],
      },
    };
  }
  if (item.kind === "unfinished" && !on("projects")) {
    const { project, ...data } = item.data;
    return { ...item, data };
  }
  return item;
}

/**
 * What the build may read of a release: nothing of a feature that is off, so none of its text,
 * images or files can reach a page, a bundle or a data file.
 */
export function releasedData({ release, items, blobs }: SiteData): SiteData {
  const site = items.find((item) => item.kind === "site")?.data as ItemData["site"] | undefined;
  if (!site) return { release, items, blobs };
  const on = (feature: FeatureId) => isOn(site.features, feature);
  const owned = items
    .filter(({ kind }) => {
      const owner = OWNER[kind];
      return owner === "every page" || (owner !== "never" && on(owner));
    })
    .map((item) => withoutParts(item, on));
  const pictures = new Set(owned.flatMap(assetsOf).map((use) => use.assetId));
  const kept = owned.filter((item) => item.kind !== "asset" || pictures.has(item.id));
  const files = new Set(kept.flatMap(blobsOf));
  return { release, items: kept, blobs: blobs.filter((blob) => files.has(blob.hash)) };
}
