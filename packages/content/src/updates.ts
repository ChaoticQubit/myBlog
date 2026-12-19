import assert from "node:assert/strict";
import { calendarDay, type EssayUpdate } from "./frontmatter";
import type { Heading } from "./render";

export type PlacedUpdate = EssayUpdate & { readonly placed: boolean };

export type ResolvedUpdates = {
  readonly updates: readonly PlacedUpdate[];
  readonly warnings: readonly string[];
};

export const UPDATE_LABELS = { correction: "Correction", judgement: "Judgement" } as const;

/**
 * The page anchor of one update. It holds an underscore, which a generated
 * heading id never does, so it cannot collide with a heading of the essay.
 */
export function updateAnchor(id: string): string {
  return `update_${id}`;
}

/**
 * Sorts updates oldest first and marks each as placed on a passage when its
 * section is a heading of the rendered essay. An update whose section has
 * vanished stays in the list at article level and adds a warning, so editing
 * a heading never breaks the build.
 */
export function resolveUpdates(
  updates: readonly EssayUpdate[],
  headings: readonly Heading[],
): ResolvedUpdates {
  const known = new Set(headings.map((heading) => heading.id));
  const warnings: string[] = [];
  const ordered = updates
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const byDate = calendarDay(a.item.date).localeCompare(calendarDay(b.item.date));
      return byDate !== 0 ? byDate : a.index - b.index;
    })
    .map(({ item }): PlacedUpdate => {
      const placed = item.section !== undefined && known.has(item.section);
      if (item.section !== undefined && !placed) {
        warnings.push(
          `update "${item.id}" names section "${item.section}", which is not a heading of the essay; showing it at article level`,
        );
      }
      return { ...item, placed };
    });
  assert.equal(ordered.length, updates.length, "every update must survive resolution");
  return { updates: ordered, warnings };
}

function escapeForPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Adds a small link after each heading that has a placed update, pointing at
 * that update in the history. The original paragraphs are never edited. The
 * markup holds only fixed words, a validated id and a calendar day, so no
 * essay text reaches it.
 */
export function markPassages(html: string, updates: readonly PlacedUpdate[]): string {
  let marked = html;
  const bySection = new Map<string, PlacedUpdate[]>();
  for (const item of updates) {
    if (!item.placed) continue;
    assert.ok(item.section !== undefined, "a placed update must name a section");
    bySection.set(item.section, [...(bySection.get(item.section) ?? []), item]);
  }
  for (const [section, items] of bySection) {
    const heading = new RegExp(
      `<h([1-6]) id="${escapeForPattern(section)}"[^>]*>[\\s\\S]*?</h\\1>`,
    );
    const marks = items
      .map(
        (item) =>
          `<p class="update-mark"><a href="#${updateAnchor(item.id)}">${UPDATE_LABELS[item.type]} on ${calendarDay(item.date)}: read what changed</a></p>`,
      )
      .join("");
    assert.ok(heading.test(marked), `heading "${section}" must be present in the html`);
    marked = marked.replace(heading, (found) => `${found}${marks}`);
  }
  return marked;
}
