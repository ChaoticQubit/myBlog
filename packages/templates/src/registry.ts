export type Accent = {
  readonly name: string;
  readonly dark: string;
  readonly light: string;
};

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
   * The accent colours the design is drawn for, as #rrggbb. The first stands in
   * for a stored colour the design does not have.
   */
  readonly accents?: readonly [Accent, ...Accent[]];
};

export const TEMPLATES: readonly TemplateInfo[] = [
  {
    id: "margin-notes",
    title: "Margin Notes",
    description: "A serif notebook with projects, sources and notes kept in the margin.",
    pickable: false,
    accents: [
      { name: "Terracotta", dark: "#f19a7e", light: "#a33923" },
      { name: "Ochre", dark: "#dcb063", light: "#7a560a" },
      { name: "Moss", dark: "#a9c181", light: "#4c6222" },
      { name: "Teal", dark: "#7cc3b6", light: "#17655b" },
      { name: "Ink blue", dark: "#92b8da", light: "#285a82" },
    ],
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

/**
 * The CSS a build writes for a site's accent. Every character comes from the
 * registry, so stored text never reaches a style sheet.
 */
export function accentCss(templateId: string, stored: string): string {
  const { accents } = templateInfo(templateId);
  if (!accents) return "";
  const wanted = stored.toLowerCase();
  const { dark, light } = accents.find((accent) => accent.dark === wanted) ?? accents[0];
  return `:root{--accent-dark:${dark};--accent-light:${light}}\n`;
}
