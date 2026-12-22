import type { Live } from "./diff";
import { assetsOf, type ItemProblem, itemKey, titleOf } from "./diff";
import { FEATURE_IDS, FEATURES, type FeatureId, type Features, isOn } from "./features";
import type { Snapshot } from "./kinds";

const MAX_PER_ARTICLE = 50;
const SINGLETONS = ["site", "profile"] as const;

type Report = (item: Snapshot, path: string, reason: string) => void;

function references(next: readonly Snapshot[], report: Report): void {
  const projects = new Set(
    next.flatMap((item) => (item.kind === "project" ? [item.data.slug] : [])),
  );
  const assets = new Set(next.flatMap((item) => (item.kind === "asset" ? [item.id] : [])));
  for (const item of next) {
    for (const { path, assetId } of assetsOf(item)) {
      if (assets.has(assetId)) continue;
      report(item, path, `uses image ${assetId}, which is not in this release. Add or replace it.`);
    }
    if (item.kind === "article" && item.data.state === "published") {
      for (const slug of item.data.projects.filter((slug) => !projects.has(slug))) {
        const reason = `links project "${slug}", which is not live. Publish the project or unlink it.`;
        report(item, "projects", reason);
      }
    }
    if (item.kind === "unfinished") {
      const { project } = item.data;
      if (project !== undefined && !projects.has(project)) {
        const reason = `points at project "${project}", which is not live. Publish it or clear it.`;
        report(item, "project", reason);
      }
    }
  }
}

/**
 * One address leads to one item. The database keeps this for the working copy, but a release
 * that takes only some of the changes can still bring two items to the same address.
 */
function slugs(next: readonly Snapshot[], report: Report): void {
  const claimed = new Map<string, string>();
  for (const item of [...next].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (item.kind !== "article" && item.kind !== "project" && item.kind !== "unfinished") continue;
    const { slug: current } = item.data;
    const previous = item.kind === "article" ? item.data.previousSlugs : [];
    for (const slug of new Set([current, ...previous])) {
      const claim = `${item.kind}:${slug}`;
      const owner = claimed.get(claim);
      if (owner === undefined) {
        claimed.set(claim, titleOf(item.kind, item.id, item.data));
        continue;
      }
      const path = slug === current ? "slug" : "previousSlugs";
      report(item, path, `claims "${slug}", as "${owner}" does. Change the slug on one of them.`);
    }
  }
}

function articles(next: readonly Snapshot[], live: readonly Live[], report: Report): void {
  const wasLive = new Set(live.map(itemKey));
  for (const item of next) {
    if (item.kind !== "article") continue;
    const { data } = item;
    if (data.state === "withdrawn") {
      if (!wasLive.has(itemKey(item))) {
        report(item, "state", "was never live, so it cannot be withdrawn. Set it back to draft.");
      }
      continue;
    }
    for (const field of ["sources", "notes", "updates"] as const) {
      if (data[field].length <= MAX_PER_ARTICLE) continue;
      report(item, field, `has more than ${MAX_PER_ARTICLE} ${field}. Remove some.`);
    }
  }
}

const named = (ids: readonly FeatureId[]) => ids.map((id) => `"${FEATURES[id].title}"`);

function featureProblems(features: Features): string[] {
  return FEATURE_IDS.filter((id) => features[id]).flatMap((id) => {
    const { title, needs, needsAny } = FEATURES[id];
    const missing = needs.filter((other) => !isOn(features, other));
    const reasons: string[] = [];
    if (missing.length > 0) {
      const list = named(missing).join(" and ");
      reasons.push(`"${title}" is on but needs ${list}. Turn that on, or turn "${title}" off.`);
    }
    if (needsAny !== undefined && !needsAny.some((other) => isOn(features, other))) {
      const list = named(needsAny).join(" or ");
      reasons.push(`"${title}" is on but needs ${list}. Turn one on, or turn "${title}" off.`);
    }
    return reasons;
  });
}

/**
 * The rules that span items, on the whole of what would be live after a release.
 * Each item on its own has already passed parseItem.
 */
export function validateRelease(next: readonly Snapshot[], live: readonly Live[]): ItemProblem[] {
  const problems: ItemProblem[] = [];
  const report: Report = (item, path, reason) => {
    const { kind, id, data } = item;
    problems.push({ kind, id, title: titleOf(kind, id, data), path, reason });
  };
  references(next, report);
  slugs(next, report);
  articles(next, live, report);
  for (const kind of SINGLETONS) {
    const found = next.filter((item) => item.kind === kind);
    if (found.length === 0) {
      const title = titleOf(kind, kind, {});
      const reason = `is missing. Fill in ${title} and publish it.`;
      problems.push({ kind, id: kind, title, path: "", reason });
    }
    for (const extra of found.slice(1)) {
      report(extra, "", `is a second ${kind}; a release holds exactly one. Leave one out.`);
    }
  }
  for (const item of next) {
    if (item.kind !== "site") continue;
    for (const reason of featureProblems(item.data.features)) report(item, "features", reason);
  }
  return problems;
}
