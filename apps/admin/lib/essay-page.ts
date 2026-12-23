import assert from "node:assert/strict";
import { type EditorJson, fromEditor, toEditor } from "@myblog/blocks/editor";
import type { ItemState } from "@myblog/site/states";
import type { Problem } from "@myblog/ui/admin/useSave";
import type { Parsed, SaveOutcome, Tx } from "./action.ts";
import {
  createArticle,
  type Essay,
  type EssayFields,
  type EssayInput,
  type EssayStatus,
  essayState,
  readArticle,
  removeArticle,
  saveArticle,
} from "./articles.ts";
import { type Database, withDatabase } from "./database.ts";

export type EssayRequest =
  | { readonly op: "new" }
  | { readonly op: "remove"; readonly id: string }
  | {
      readonly op: "save";
      readonly id: string;
      readonly title: string;
      readonly content: unknown;
      readonly date: string;
      readonly tags: string;
      readonly summary: string;
      readonly slug: string;
      readonly follows: boolean;
      readonly state: EssayStatus;
    };

/** What is stored after a request: `held` says what was not stored as sent, field by field. */
export type EssayStored = {
  readonly id: string;
  readonly slug: string;
  readonly state: EssayStatus;
  readonly held: readonly Held[];
};

/** `unsaved` is true when the value the owner sent is not the one stored. */
export type Held = Problem & { readonly unsaved: boolean };

export type EssayPage = {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly content: EditorJson;
  readonly date: string;
  readonly tags: string;
  readonly summary: string;
  readonly slug: string;
  readonly follows: boolean;
  readonly state: EssayStatus;
  readonly liveSlug: string | null;
  readonly standing: ItemState | "unknown";
  readonly reason?: string;
};

type Save = Extract<EssayRequest, { op: "save" }>;

const MAX_ADDRESS = 80;
const TAKEN_BY_THE_SITE = ["index", "feed", "page"];
const NEW_ADDRESS = /^untitled(-\d+)?$/;

/** The address a title asks for: empty when it has no letter or number an address can carry. */
export function addressOf(title: string): string {
  const words = title
    .normalize("NFKD")
    .replace(/\p{M}|['’]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, MAX_ADDRESS)
    .replace(/-+$/, "");
  return TAKEN_BY_THE_SITE.includes(words) ? `${words}-essay` : words;
}

const numbered = (address: string, next: number): string => {
  const end = `-${next}`;
  return `${address.slice(0, MAX_ADDRESS - end.length).replace(/-+$/, "")}${end}`;
};

/** Whether `slug` is one the title gave, so that a new title may still replace it. */
export function followsTitle(slug: string, title: string): boolean {
  if (NEW_ADDRESS.test(slug)) return true;
  const wanted = addressOf(title);
  if (wanted === "") return false;
  const next = /-(\d+)$/.exec(slug)?.[1];
  return slug === wanted || (next !== undefined && slug === numbered(wanted, Number(next)));
}

const text = (value: unknown): value is string => typeof value === "string";
const UNREADABLE: Problem = {
  path: "",
  reason: "The changes could not be read. Reload the page and try again.",
};

export function parseEssayRequest(value: unknown): Parsed<EssayRequest> {
  const fail = { ok: false, problems: [UNREADABLE] } as const;
  if (typeof value !== "object" || value === null) return fail;
  const sent = value as Record<string, unknown>;
  const { op, id } = sent;
  if (op === "new") return { ok: true, data: { op } };
  if (!text(id)) return fail;
  if (op === "remove") return { ok: true, data: { op, id } };
  const { title, content, date, tags, summary, slug, follows, state } = sent;
  if (op !== "save" || !text(title) || !text(date) || !text(tags)) return fail;
  if (!text(summary) || !text(slug) || typeof follows !== "boolean") return fail;
  if (state !== "draft" && state !== "ready" && state !== "withdrawn") return fail;
  return {
    ok: true,
    data: { op, id, title, content, date, tags, summary, slug, follows, state },
  };
}

/** A refusal of the text in the owner's words, at the note it is in when it is in one. */
function ofText({ path, reason }: Problem): Problem {
  const note = /^notes\.([^.[]+)/.exec(path)?.[1];
  if (note) return { path: `notes.${note}`, reason: `Not saved: a note ${reason}.` };
  return { path: "body", reason: `Not saved: a part of the text ${reason}.` };
}

type Field = "title" | "slug" | "summary" | "publishedOn" | "tags";

const fieldOf = (path: string): Field | null => {
  const name = path === "updatedOn" ? "publishedOn" : path.replace(/\[\d+\]$/, "");
  return ["title", "slug", "summary", "publishedOn", "tags"].includes(name)
    ? (name as Field)
    : null;
};

const NEEDED: Partial<Record<Field, string>> = {
  title: "a title",
  summary: "a summary",
  publishedOn: "a date",
};

type Before = { fields: EssayFields; liveSlug: string | null };

/**
 * The fields to try again with after a refusal of `path`, and the sentence for it. What is stored
 * stays where the new value cannot be. A live essay is never turned back into a draft, because
 * the next release would take it off the site.
 */
function without(
  fields: EssayFields,
  held: Before,
  field: Field,
  problem: Problem,
  asked: EssayStatus,
) {
  const missing = asked === "ready" && !fields[field as "title"] && NEEDED[field];
  const kept = held.liveSlug !== null && held.fields.state === "ready";
  if (missing && !kept) {
    return {
      fields: { ...fields, state: "draft" as const },
      problem: { path: field, reason: `Add ${NEEDED[field]} to make it ready.`, unsaved: false },
    };
  }
  const reason = missing
    ? `A live essay needs ${NEEDED[field]}, so the earlier one is kept.`
    : problem.path === "updatedOn"
      ? `The date cannot be after ${held.fields.updatedOn}, when the essay was last updated.`
      : `${problem.reason} The earlier one is kept.`;
  return {
    fields: { ...fields, [field]: held.fields[field] },
    problem: { path: field, reason, unsaved: true },
  };
}

async function freeAddress(tx: Tx, id: string, wanted: string): Promise<string> {
  const rows = await tx<{ address: string }[]>`
    select unnest(array_append(previous_slugs, slug)) as address from articles where id <> ${id}
    union
    select data ->> 'slug' from public_items where kind = 'article' and item_id <> ${id}
    union
    select jsonb_array_elements_text(data -> 'previousSlugs') from public_items
    where kind = 'article' and item_id <> ${id}`;
  const used = new Set(rows.map((row) => row.address));
  let address = wanted;
  for (let next = 2; used.has(address); next += 1) address = numbered(wanted, next);
  return address;
}

async function heldFields(tx: Tx, id: string): Promise<Before | null> {
  const [row] = await tx<(Record<string, unknown> & { live: string | null })[]>`
    select a.slug, a.title, a.summary, a.tags, a.state, a.published_on::text as "publishedOn",
      a.updated_on::text as "updatedOn", a.session_book as book, a.session_film as film,
      a.session_game as game, a.session_note as note, a.seo_title as "shareTitle",
      a.seo_description as description, a.social_asset_id::text as "imageId", a.noindex,
      (select s.data ->> 'slug' from release_items i
        join releases r on r.id = i.release_id and r.state = 'applied'
        join snapshots s on s.hash = i.after_hash and s.kind = i.kind and s.item_id = i.item_id
        where i.kind = 'article' and i.item_id = a.id::text
        order by r.applied_order desc limit 1) as live
    from articles a where a.id = ${id} for update of a`;
  if (!row) return null;
  const { live, book, film, game, note, shareTitle, description, imageId, noindex, ...rest } = row;
  const fields = {
    ...rest,
    session: { book, film, game, note },
    share: { title: shareTitle, description, imageId, noindex },
  } as EssayFields;
  return { fields, liveSlug: live };
}

const blankAsEmpty = (value: string): string => (value.trim() === "" ? "" : value);

async function saveEssay(
  tx: Tx,
  sent: Save,
  version: string | null,
): Promise<SaveOutcome<EssayStored>> {
  const read = fromEditor(sent.content);
  if (!read.ok) return { status: "invalid", problems: read.problems.map(ofText) };
  if (!/^[0-9a-f-]{36}$/i.test(sent.id)) return { status: "not_found" };
  await tx`select pg_advisory_xact_lock(hashtextextended('public.articles.slug', 0))`;
  const held = await heldFields(tx, sent.id);
  if (!held) return { status: "not_found" };

  const wanted = sent.follows && held.liveSlug === null ? addressOf(sent.title) : "";
  let fields: EssayFields = {
    ...held.fields,
    slug: wanted === "" ? sent.slug : await freeAddress(tx, sent.id, wanted),
    title: blankAsEmpty(sent.title),
    summary: blankAsEmpty(sent.summary),
    tags: [...new Set(sent.tags.split(",").map((tag) => tag.trim()))].filter(Boolean),
    publishedOn: sent.date || null,
    state: sent.state,
  };
  const reported = new Map<Field, Held>();
  for (;;) {
    const input: EssayInput = { id: sent.id, fields, doc: read.doc, notes: read.notes };
    const outcome = await saveArticle(tx, input, version);
    if (outcome.status === "saved") {
      const { slug, state } = fields;
      const stored = { id: sent.id, slug, state, held: [...reported.values()] };
      return { ...outcome, value: stored };
    }
    if (outcome.status !== "invalid") return outcome;
    const refused = outcome.problems.map((problem) => ({ problem, field: fieldOf(problem.path) }));
    if (refused.some(({ field }) => field === null || reported.has(field))) return outcome;
    for (const { problem, field } of refused) {
      assert(field !== null, "every refusal left is of a field");
      if (reported.has(field)) continue;
      const next = without(fields, held, field, problem, sent.state);
      fields = next.fields;
      reported.set(field, next.problem);
    }
  }
}

/** The one save of the essay screens: makes, stores or removes an essay. */
export async function saveEssayRequest(
  tx: Tx,
  request: EssayRequest,
  version: string | null,
): Promise<SaveOutcome<EssayStored>> {
  const gone = { slug: "", state: "draft", held: [] } as const;
  if (request.op === "save") return saveEssay(tx, request, version);
  const outcome =
    request.op === "new" ? await createArticle(tx) : await removeArticle(tx, request.id, version);
  if (outcome.status !== "saved") return outcome;
  return { ...outcome, value: { ...gone, id: outcome.value.id } };
}

/** One essay as its page shows it beside the saved copy it was read from, or null. */
export async function readEssayPage(
  id: string,
  database: Database = withDatabase,
): Promise<{ page: EssayPage; essay: Essay } | null> {
  const essay: Essay | null = await readArticle(id, database);
  if (!essay) return null;
  const { fields, liveSlug } = essay;
  const { state: standing, reason } = await essayState(essay.id, database);
  const page: EssayPage = {
    id: essay.id,
    version: essay.version,
    title: fields.title,
    content: toEditor(essay.doc, essay.notes),
    date: fields.publishedOn ?? "",
    tags: fields.tags.join(", "),
    summary: fields.summary,
    slug: fields.slug,
    follows: liveSlug === null && followsTitle(fields.slug, fields.title),
    state: fields.state,
    liveSlug,
    standing,
    reason,
  };
  return { page, essay };
}

/** Where an essay stands against the live site now, or null when there is no such essay. */
export async function readEssayStanding(id: string, database: Database = withDatabase) {
  const essay = await readArticle(id, database);
  if (!essay) return null;
  const { state: standing, reason } = await essayState(essay.id, database);
  return { standing, reason, liveSlug: essay.liveSlug };
}
