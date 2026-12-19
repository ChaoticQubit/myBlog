import { invariant } from "./invariant";

export const MAX_REFERENCES = 3;

/**
 * Numbers the first min(3, n) projects 1..min(3, n) in owner order.
 * Numbers are local to one page. Later projects get no number.
 */
export function numberProjects(slugs: readonly string[]): ReadonlyMap<string, number> {
  invariant(new Set(slugs).size === slugs.length, "project slugs must be unique");
  const numbers = new Map<string, number>();
  for (const [index, slug] of slugs.slice(0, MAX_REFERENCES).entries()) {
    numbers.set(slug, index + 1);
  }
  invariant(numbers.size === Math.min(MAX_REFERENCES, slugs.length), "numbering covers the head");
  return numbers;
}

/** Returns the reference number of a linked project, or undefined when it is not visible. */
export function referenceNumber(
  numbers: ReadonlyMap<string, number>,
  slug: string | undefined,
): number | undefined {
  return slug === undefined ? undefined : numbers.get(slug);
}
