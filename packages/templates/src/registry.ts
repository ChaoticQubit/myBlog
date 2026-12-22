export type TemplateInfo = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  /**
   * False for a template the owner is never offered.
   */
  readonly pickable: boolean;
  /**
   * A public path to a picture of the design.
   */
  readonly preview?: string;
  /**
   * The accent colours the design is drawn for, as #rrggbb.
   */
  readonly accents?: readonly string[];
};

export const TEMPLATES: readonly TemplateInfo[] = [
  {
    id: "margin-notes",
    title: "Margin Notes",
    description: "A serif notebook with projects, sources and notes kept in the margin.",
    pickable: false,
    accents: ["#f19a7e"],
  },
  {
    id: "fixture",
    title: "Fixture",
    description: "Bare markup that holds the template contract in tests and build checks.",
    pickable: false,
  },
];

export const DEFAULT_TEMPLATE_ID = "margin-notes";

export function templateInfo(id: string): TemplateInfo {
  const found = TEMPLATES.find((entry) => entry.id === id);
  if (found) return found;
  const known = TEMPLATES.map((entry) => entry.id).join(", ");
  throw new Error(`unknown template "${id}"; known templates: ${known}`);
}

/**
 * The template a build ships: MYBLOG_TEMPLATE, else the chosen one, else the default.
 */
export function activeTemplateId(
  chosen: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): string {
  return templateInfo(env.MYBLOG_TEMPLATE || chosen || DEFAULT_TEMPLATE_ID).id;
}
