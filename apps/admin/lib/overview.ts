import assert from "node:assert/strict";
import { type FeatureId, type Features, isOn } from "@myblog/site/features";
import type { ItemKind } from "@myblog/site/kinds";
import { listReleases, type ReleaseSummary } from "@myblog/site/release";
import type { Review } from "@myblog/ui/admin/MakeLive";
import type { OverviewData, Step, Went } from "@myblog/ui/admin/Overview";
import { type Database, withDatabase } from "./database.ts";
import { contentRoot } from "./essays.ts";
import { gatherHealth, type HealthRow } from "./health.ts";
import { readReview } from "./make-live.ts";
import { readFrameState } from "./sections.ts";

const LISTED = 5;
const RECENT = 4;
const RELEASES_READ = 30;
const TIMEOUT_MS = 3000;

const NOUNS: Readonly<Record<ItemKind, string>> = {
  article: "essay",
  unfinished: "rough idea",
  project: "project",
  shelf: "shelf entry",
  resume: "résumé entry",
  resume_pdf: "résumé PDF",
  profile: "profile",
  contact: "contact link",
  fact: "fact",
  voice: "chat voice",
  asset: "image",
  page: "page",
  site: "site settings",
};
const HAPPENED = { new: "New", edited: "Edited", removed: "Removed" } as const;

const BROKEN: Readonly<Record<string, Omit<Step, "title">>> = {
  sync: { sentence: "The last GitHub sync failed.", href: "/projects" },
  deploy: { sentence: "The last rebuild of your public site did not start.", href: "/health" },
  pins: { sentence: "An essay file cannot be loaded.", href: "/health" },
};
const UNCHECKED = { sentence: "This could not be checked.", href: "/health" };

const STARTS: readonly (Step & { feature?: FeatureId })[] = [
  {
    title: "Say who you are",
    sentence: "Add your name and a short bio.",
    href: "/profile",
  },
  {
    title: "Write your first essay",
    sentence: "It stays private until you make it live.",
    href: "/writing",
    feature: "writing",
  },
  {
    title: "Choose your projects",
    sentence: "Pick which GitHub repositories to show.",
    href: "/projects",
    feature: "projects",
  },
  {
    title: "Fill your shelf",
    sentence: "Add what you are reading or watching.",
    href: "/shelf",
    feature: "shelf",
  },
];

export type Read = {
  review: Review;
  releases: readonly ReleaseSummary[];
  health: readonly HealthRow[];
  features: Features | null;
};

/**
 * `waiting` is what the top bar shows, so the changes are compared once for the whole page.
 */
export type Overview = { data: OverviewData; waiting: number | null };

const noteOf = (kind: ItemKind, change: keyof typeof HAPPENED) => {
  if (kind === "site") return HAPPENED[change];
  if (kind === "shelf" && change === "new") return "Added to shelf";
  return `${HAPPENED[change]} ${NOUNS[kind]}`;
};

export function wentLive(releases: readonly ReleaseSummary[]): Went[] {
  return releases
    .filter((release) => release.state === "applied")
    .flatMap(({ id, appliedAt, changes }) => {
      assert.ok(appliedAt !== null, "an applied release has no time");
      return changes.map((change) => ({
        key: `${id}:${change.kind}:${change.id}`,
        title: change.title,
        note: noteOf(change.kind, change.change),
        when: appliedAt,
      }));
    })
    .slice(0, RECENT);
}

/**
 * Only a row that health marks as an error. A warning or a part never set up is not broken.
 */
export function healthSteps(rows: readonly HealthRow[]): Step[] {
  return rows
    .filter((row) => row.status === "error")
    .map(({ key, label, detail }) => ({
      title: label,
      ...(detail.startsWith("could not be read") ? UNCHECKED : (BROKEN[key] ?? UNCHECKED)),
    }));
}

export function overviewOf({ review, releases, health, features }: Read): Overview {
  const stats = features !== null && !isOn(features, "stats") ? "off" : "on";
  const fresh = !review.everReleased && review.changes.every(({ key }) => key.startsWith("site:"));
  const starts = fresh
    ? STARTS.filter(({ feature }) => !feature || !features || isOn(features, feature)).map(
        ({ title, sentence, href }) => ({ title, sentence, href }),
      )
    : [];
  return {
    data: {
      stats,
      waiting: review.changes.slice(0, LISTED),
      more: Math.max(0, review.changes.length - LISTED),
      went: stats === "off" ? null : wentLive(releases),
      attention: [
        ...review.blockers.filter(({ href }) => !starts.some((start) => start.href === href)),
        ...review.unreadable,
        ...healthSteps(health),
      ],
      starts,
    },
    waiting: review.token === "" ? null : review.changes.length,
  };
}

/**
 * Everything the start page shows, read once. Null when the database does not answer in time or
 * a read fails. Never throws.
 */
export async function readOverview(
  database: Database = withDatabase,
  timeoutMs = TIMEOUT_MS,
): Promise<Overview | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const read = database(async (connection) =>
    overviewOf({
      review: await readReview(connection),
      releases: await listReleases(connection, RELEASES_READ),
      health: await gatherHealth(connection, contentRoot()),
      features: (await readFrameState(() => connection)).features,
    }),
  );
  try {
    return await Promise.race([read, late]);
  } catch (error) {
    console.error("reading the overview failed", error instanceof Error ? error.message : error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
