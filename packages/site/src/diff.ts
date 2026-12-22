import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { type Block, walk } from "@myblog/blocks/model";
import { ITEM_KINDS, type ItemKind, type Snapshot } from "./kinds";

export type ItemProblem = {
  readonly kind: ItemKind;
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly reason: string;
};

export type AssetUse = { readonly path: string; readonly assetId: string };

export const itemKey = (item: { readonly kind: ItemKind; readonly id: string }) =>
  `${item.kind}:${item.id}`;

const FIXED_TITLES: Partial<Record<ItemKind, string>> = {
  resume_pdf: "Résumé PDF",
  voice: "Voice",
  site: "Site settings",
};
const TITLE_FIELDS = ["title", "label", "name", "caption", "alt", "slug"] as const;

/**
 * The words a person knows an item by. Takes unparsed data too, so a broken item can be named.
 */
export function titleOf(kind: ItemKind, id: string, data: object): string {
  const fixed = FIXED_TITLES[kind];
  if (fixed !== undefined) return fixed;
  const fields = data as Record<string, unknown>;
  const found = TITLE_FIELDS.map((field) => fields[field]).find(
    (value): value is string => typeof value === "string" && value.trim() !== "",
  );
  if (kind === "asset") return found ?? `Image ${id.slice(0, 8)}`;
  if (kind === "profile") return found === undefined ? "Profile" : `Profile: ${found}`;
  return found ?? `${kind} ${id}`;
}

function bodyOf(item: Snapshot): readonly Block[] {
  switch (item.kind) {
    case "article":
      return item.data.state === "published" ? item.data.body.blocks : [];
    case "unfinished":
    case "profile":
    case "page":
      return item.data.body.blocks;
    default:
      return [];
  }
}

/** Every place an item points at an image of the media library. */
export function assetsOf(item: Snapshot): AssetUse[] {
  const uses: AssetUse[] = [];
  for (const visit of walk(bodyOf(item))) {
    if (visit.kind === "block" && visit.block.type === "image") {
      uses.push({ path: "body", assetId: visit.block.assetId });
    }
  }
  if (item.kind === "article" && item.data.state === "published") {
    const { imageId } = item.data.share;
    if (imageId !== undefined) uses.push({ path: "share.imageId", assetId: imageId });
  }
  return uses;
}

/** The blob hashes a snapshot lists, each once, sorted. */
export function blobsOf(item: Snapshot): string[] {
  if (item.kind === "resume_pdf") return [item.data.blob];
  if (item.kind !== "asset") return [];
  return [...new Set(item.data.variants.map((variant) => variant.blob))].sort();
}

export type Live = Snapshot & { readonly hash: string };

export type Change = {
  readonly kind: ItemKind;
  readonly id: string;
  readonly title: string;
  readonly change: "new" | "edited" | "removed";
  readonly before: Live | null;
  readonly after: Snapshot | null;
};

function byKey<T extends Snapshot>(items: readonly T[]): Map<string, T> {
  const map = new Map(items.map((item) => [itemKey(item), item]));
  assert.equal(map.size, items.length, "an item is listed twice");
  return map;
}

function changeOf(item: Snapshot, before: Live | null, after: Snapshot | null): Change {
  const textFree = after?.kind === "article" && after.data.state === "withdrawn";
  const named = textFree && before !== null ? before : item;
  return {
    kind: item.kind,
    id: item.id,
    title: titleOf(named.kind, named.id, named.data),
    change: before === null ? "new" : after === null ? "removed" : "edited",
    before,
    after,
  };
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * What publishing the working copy would change, by kind, title and id. An `unreadable` item is
 * one the working copy still holds but could not be read, so it is not offered as removed.
 */
export function diff(
  working: readonly Snapshot[],
  live: readonly Live[],
  unreadable: readonly { readonly kind: ItemKind; readonly id: string }[] = [],
): Change[] {
  const next = byKey(working);
  const current = byKey(live);
  const broken = new Set(unreadable.map(itemKey));
  const changes: Change[] = [];
  for (const [key, after] of next) {
    const before = current.get(key) ?? null;
    if (before === null || !isDeepStrictEqual(before.data, after.data)) {
      changes.push(changeOf(after, before, after));
    }
  }
  for (const [key, before] of current) {
    if (!next.has(key) && !broken.has(key)) changes.push(changeOf(before, before, null));
  }
  return changes.sort(
    (a, b) =>
      ITEM_KINDS.indexOf(a.kind) - ITEM_KINDS.indexOf(b.kind) ||
      compare(a.title, b.title) ||
      compare(a.id, b.id),
  );
}
