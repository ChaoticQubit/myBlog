import assert from "node:assert/strict";
import {
  DEFAULT_FEATURES,
  FEATURE_IDS,
  FEATURES,
  type FeatureId,
  type Features,
} from "@myblog/site/features";
import type { Snapshot } from "@myblog/site/kinds";
import {
  DEFAULT_SITE_DESIGN,
  DEFAULT_SITE_IDENTITY,
  parseSiteDesign,
  parseSiteFeatures,
  parseSiteIdentity,
  SITE_KEYS,
  type SiteDesign,
  type SiteIdentity,
  type Parsed as SiteParsed,
} from "@myblog/site/settings";
import { readWorking } from "@myblog/site/working";
import { TEMPLATES, type TemplateInfo } from "@myblog/templates/registry";
import type { FeatureRow, StoredPart, TemplateChoice } from "@myblog/ui/admin/SettingsScreens";
import type { Problem } from "@myblog/ui/admin/useSave";
import { type ActionDeps, action, type Parsed, type SaveOutcome, type Tx } from "./action.ts";
import { type Database, withDatabase } from "./database.ts";

export const SETTINGS_TABS = [
  { slug: "", href: "/settings", label: "Features" },
  { slug: "connections", href: "/settings/connections", label: "Connections" },
  { slug: "site", href: "/settings/site", label: "Site" },
  { slug: "data", href: "/settings/data", label: "Data" },
] as const;

export type Part = keyof typeof SITE_KEYS;

export type StoredSite = {
  readonly features: StoredPart<Features>;
  readonly identity: StoredPart<SiteIdentity>;
  readonly design: StoredPart<SiteDesign>;
};

type Row = { key: string; value: unknown; version: string; public: boolean };

const FIELDS: Readonly<Record<string, { label: string; rule: string }>> = {
  name: { label: "Site name", rule: "Write a name of up to 100 characters, on one line." },
  origin: {
    label: "Site address",
    rule: "Write it like https://example.com, with nothing after the name.",
  },
  language: { label: "Language", rule: "Write a language tag such as en, fr or pt-BR." },
  chatOpener: { label: "First line of the chat", rule: "Write 1 to 500 characters." },
  templateId: { label: "Template", rule: "Choose a template from the list." },
  accent: { label: "Accent colour", rule: "Choose one of this template's colours." },
  colorMode: { label: "Opening look", rule: "Choose dark or light." },
  features: { label: "Feature switches", rule: "Each one must be on or off." },
};

const UNREADABLE = "The changes could not be read. Reload the page and try again.";
const UNKNOWN_KEY = "It holds a setting that is not known: ";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fieldOf = (path: string) => FIELDS[path.split(".")[0] ?? ""];

/** One parser problem in words for the owner. */
function sentence({ path, reason }: Problem): string {
  if (reason === "is an unknown key") return `${UNKNOWN_KEY}${path}.`;
  const field = fieldOf(path);
  return field ? `${field.label}: ${field.rule}` : "It is not stored in a form that can be read.";
}

function part<T>(
  row: Row | undefined,
  parse: (stored: unknown) => SiteParsed<T>,
  defaults: T,
  refuse: (data: T) => string | null = () => null,
): StoredPart<T> {
  const parsed = parse(row?.value);
  const refusal = parsed.ok ? refuse(parsed.data) : null;
  if (parsed.ok && refusal === null) {
    const hidden = row !== undefined && !row.public;
    return { kind: "ok", version: row?.version ?? null, data: parsed.data, hidden };
  }
  assert(row !== undefined, "only a stored row can be broken");
  const problems = parsed.ok ? [refusal as string] : parsed.problems.map(sentence);
  return { kind: "broken", version: row.version, problems: [...new Set(problems)], defaults };
}

/**
 * What the three stored rows hold. A missing row takes the defaults, and one that cannot be read
 * says which part is wrong.
 */
export function readParts(rows: readonly Row[], templates: readonly TemplateInfo[]): StoredSite {
  const row = (key: string) => rows.find((each) => each.key === key);
  return {
    features: part(row(SITE_KEYS.features), parseSiteFeatures, DEFAULT_FEATURES),
    identity: part(row(SITE_KEYS.identity), parseSiteIdentity, DEFAULT_SITE_IDENTITY),
    design: part(row(SITE_KEYS.design), parseSiteDesign, DEFAULT_SITE_DESIGN, (design) =>
      templates.some((each) => each.id === design.templateId)
        ? null
        : "Template: The stored one is not installed.",
    ),
  };
}

export async function readStoredSite(
  database: Database = withDatabase,
  templates: readonly TemplateInfo[] = TEMPLATES,
): Promise<StoredSite> {
  const rows = await database(
    (c) => c.sql<Row[]>`
      select key, value, public, updated_at::text as version from settings
      where key in ${c.sql(Object.values(SITE_KEYS))}`,
  );
  return readParts(rows, templates);
}

const PAGE_CONTENT: Partial<Record<FeatureId, (item: Snapshot) => boolean>> = {
  writing: (item) => item.kind === "article" && item.data.state === "published",
  unfinished: (item) => item.kind === "unfinished",
  projects: (item) => item.kind === "project",
  shelf: (item) => item.kind === "shelf",
  resume: (item) => item.kind === "resume" || item.kind === "resume_pdf",
  contact: (item) => item.kind === "contact",
};

/**
 * The switches in the order the owner sees them, with the dashboard's own words where they differ
 * from the registry's.
 */
const SWITCHES: Readonly<Record<FeatureId, { title?: string; description?: string }>> = {
  writing: {},
  unfinished: { title: "Unfinished notes" },
  projects: { description: "Picked repositories from GitHub" },
  shelf: {},
  resume: {},
  chat: { title: "Ask me chat" },
  search: {},
  contact: { title: "Contact page" },
  rss: {},
  stats: {},
  contact_form: {},
  comments: {},
  newsletter: {},
};

/** The switches of the registry, each marked when its page has nothing to show. */
export function featureRows(snapshots: readonly Snapshot[]): FeatureRow[] {
  return (Object.keys(SWITCHES) as FeatureId[]).map((id) => {
    const { title, description, needs, needsAny = [] } = { ...FEATURES[id], ...SWITCHES[id] };
    const fills = PAGE_CONTENT[id];
    const empty = fills !== undefined && !snapshots.some(fills);
    return { id, title, description, needs, needsAny, empty };
  });
}

export async function readFeatureRows(database: Database = withDatabase): Promise<FeatureRow[]> {
  const { snapshots } = await database((c) => readWorking(c));
  return featureRows(snapshots);
}

/** The templates the owner is offered: the pickable ones and always the one in use. */
export function designChoices(templates: readonly TemplateInfo[], inUse: string): TemplateChoice[] {
  assert(
    templates.some((each) => each.id === inUse),
    "the template in use is not in the registry",
  );
  return templates
    .filter((each) => each.pickable || each.id === inUse)
    .map(({ id, title, description, accents = [] }) => ({ id, title, description, accents }));
}

function keyProblems(value: unknown, keys: readonly string[]): Problem[] {
  if (!isObject(value)) return [{ path: "", reason: UNREADABLE }];
  const unknown = Object.keys(value)
    .filter((key) => !keys.includes(key))
    .map((key) => ({ path: "", reason: `${UNKNOWN_KEY}${key.slice(0, 40)}.` }));
  const missing = keys
    .filter((key) => !Object.hasOwn(value, key))
    .map((key) => ({ path: key, reason: "This setting is missing. Reload the page." }));
  return [...unknown, ...missing];
}

const inWords = (problems: readonly Problem[]): Problem[] =>
  problems.map(({ path }) => ({ path, reason: fieldOf(path)?.rule ?? UNREADABLE }));

function parseFeatureSwitches(value: unknown): Parsed<Features> {
  const keys = keyProblems(value, FEATURE_IDS);
  if (keys.length > 0) return { ok: false, problems: keys };
  const parsed = parseSiteFeatures(value);
  return parsed.ok ? parsed : { ok: false, problems: inWords(parsed.problems) };
}

function parseIdentity(value: unknown): Parsed<SiteIdentity> {
  const keys = keyProblems(value, Object.keys(DEFAULT_SITE_IDENTITY));
  if (keys.length > 0) return { ok: false, problems: keys };
  const parsed = parseSiteIdentity(value);
  return parsed.ok ? parsed : { ok: false, problems: inWords(parsed.problems) };
}

function parseDesign(templates: readonly TemplateInfo[]) {
  return (value: unknown): Parsed<SiteDesign> => {
    const keys = keyProblems(value, Object.keys(DEFAULT_SITE_DESIGN));
    if (keys.length > 0) return { ok: false, problems: keys };
    const parsed = parseSiteDesign(value);
    if (!parsed.ok) return { ok: false, problems: inWords(parsed.problems) };
    const template = templates.find((each) => each.id === parsed.data.templateId);
    const accent = parsed.data.accent.toLowerCase();
    const wrong = !template
      ? "templateId"
      : template.accents && !template.accents.some((each) => each.dark === accent)
        ? "accent"
        : null;
    if (wrong) return { ok: false, problems: inWords([{ path: wrong, reason: "" }]) };
    return { ok: true, data: { ...parsed.data, accent } };
  };
}

/**
 * Writes one settings row if it is still at the version the owner saw. updated_at is compared as
 * text, because a Date would drop its microseconds.
 */
async function store<T>(
  tx: Tx,
  key: string,
  data: T,
  version: string | null,
): Promise<SaveOutcome<T>> {
  const json = JSON.stringify(data);
  const [written] =
    version === null
      ? await tx<{ version: string }[]>`
          insert into settings (key, value, public) values (${key}, ${json}::text::jsonb, true)
          on conflict (key) do nothing returning updated_at::text as version`
      : await tx<{ version: string }[]>`
          update settings set value = ${json}::text::jsonb, public = true
          where key = ${key} and updated_at::text = ${version}
          returning updated_at::text as version`;
  if (written) return { status: "saved", version: written.version, value: data };
  const [current] = await tx<{ version: string }[]>`
    select updated_at::text as version from settings where key = ${key}`;
  return current ? { status: "conflict", version: current.version } : { status: "not_found" };
}

/**
 * The three save handlers. Each is built once, so a repeated request gets its first answer back.
 */
export function settingsRoutes({
  templates = TEMPLATES,
  ...deps
}: ActionDeps & { templates?: readonly TemplateInfo[] } = {}): Record<
  Part,
  (request: Request) => Promise<Response>
> {
  return {
    features: action(
      {
        parse: parseFeatureSwitches,
        save: (tx, data, version) => store(tx, SITE_KEYS.features, data, version),
      },
      deps,
    ),
    identity: action(
      {
        parse: parseIdentity,
        save: (tx, data, version) => store(tx, SITE_KEYS.identity, data, version),
      },
      deps,
    ),
    design: action(
      {
        parse: parseDesign(templates),
        save: async (tx, data, version) => {
          const [row] = await tx<{ value: unknown }[]>`
            select value from settings where key = ${SITE_KEYS.design}`;
          const current = parseSiteDesign(row?.value);
          const offered =
            data.templateId === DEFAULT_SITE_DESIGN.templateId ||
            (current.ok && data.templateId === current.data.templateId) ||
            templates.some((each) => each.id === data.templateId && each.pickable);
          if (!offered) {
            return {
              status: "invalid",
              problems: inWords([{ path: "templateId", reason: "" }]),
            };
          }
          return store(tx, SITE_KEYS.design, data, version);
        },
      },
      deps,
    ),
  };
}
