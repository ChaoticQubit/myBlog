import { diff, type ItemProblem, itemKey, type Live } from "./diff";
import type { ItemKind, Snapshot } from "./kinds";

export type ItemState = "live" | "new" | "edited" | "leaving" | "hidden" | "unreadable";

/**
 * Where each item of one kind stands between the working copy and what visitors see. `leaving` is
 * live and goes with the next release; `hidden` is in neither, as a private entry is.
 */
export function itemStates(
  kind: ItemKind,
  working: readonly Snapshot[],
  live: readonly Live[],
  problems: readonly Pick<ItemProblem, "kind" | "id">[] = [],
): (id: string) => ItemState {
  const states = new Map<string, ItemState>(live.map((item) => [itemKey(item), "live"]));
  for (const change of diff(working, live, problems)) {
    states.set(itemKey(change), change.change === "removed" ? "leaving" : change.change);
  }
  for (const problem of problems) states.set(itemKey(problem), "unreadable");
  return (id) => states.get(itemKey({ kind, id })) ?? "hidden";
}
