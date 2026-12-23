import assert from "node:assert/strict";
import type { Notes } from "@myblog/blocks/from-markdown";
import { type Doc, type Inline, walk } from "@myblog/blocks/model";
import { parseDoc } from "@myblog/blocks/parse";
import type { Connection } from "@myblog/db/client";
import type { ArticleSource } from "@myblog/site/kinds";
import { toLive, UnreadableItem } from "@myblog/site/live";
import { citedIn, parseItem } from "@myblog/site/parse";
import { type ItemState, itemStates } from "@myblog/site/states";
import { readWorking } from "@myblog/site/working";
import type { Problem } from "@myblog/ui/admin/useSave";
import type { SaveOutcome, Tx } from "./action.ts";
import { type Database, withDatabase } from "./database.ts";

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_NOTE_BYTES = 100_000;
const MAX_NOTES = 50;
const MAX_PREVIOUS = 50;

/**
 * The request limit of an essay save. The largest text `parseDoc` accepts is 200,000 references
 * to 100 character note ids plus 4,999 images, about 27 MB of JSON, and 50 notes add 5 MB.
 * The table stores far less, and `saveArticle` refuses that with a path instead of a bare 413.
 */
export const MAX_ESSAY_BYTES = 32 * 1024 * 1024;

const TOO_LARGE: Problem = {
  path: "body",
  reason: "The essay is too large to store. Make it shorter.",
};

/** What an `action()` route that saves essays passes along with its parser and save function. */
export const ESSAY_LIMITS = {
  maxBytes: MAX_ESSAY_BYTES,
  constraints: { articles_body_check: TOO_LARGE },
} as const;

export type EssayStatus = "draft" | "ready" | "withdrawn";

export type EssayFields = {
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly tags: readonly string[];
  readonly state: EssayStatus;
  readonly publishedOn: string | null;
  readonly updatedOn: string | null;
  readonly session: {
    readonly book: string | null;
    readonly film: string | null;
    readonly game: string | null;
    readonly note: string | null;
  };
  readonly share: {
    readonly title: string | null;
    readonly description: string | null;
    readonly imageId: string | null;
    readonly noindex: boolean;
  };
};

export type EssayInput = {
  readonly id: string;
  readonly fields: EssayFields;
  readonly doc: Doc;
  readonly notes: Notes;
};

export type RichNote = {
  readonly key: string;
  readonly kind: "source" | "compare";
  readonly sourceKey: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
};

export type Essay = EssayInput & {
  readonly version: string;
  readonly previousSlugs: readonly string[];
  readonly liveSlug: string | null;
  readonly richNotes: readonly RichNote[];
  readonly sources: readonly ArticleSource[];
};

export type EssayListItem = {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly slug: string;
  readonly publishedOn: string | null;
  readonly tags: readonly string[];
  readonly status: EssayStatus;
  readonly state: ItemState | "unknown";
  readonly reason?: string;
};

type Stored = { id: string };

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION_PATTERN = /^[1-9]\d{0,8}$/;

const idOf = (value: unknown): string | null =>
  typeof value === "string" && ID_PATTERN.test(value) ? value.toLowerCase() : null;

const invalid = <V>(problems: readonly Problem[]): SaveOutcome<V> => ({
  status: "invalid",
  problems: [...problems],
});

const UNVERSIONED: SaveOutcome<Stored> = invalid([
  { path: "", reason: "This page is out of date. Reload it and try again." },
]);

const audit = (tx: Tx, action: string, id: string) =>
  tx`insert into audit_events (action, subject_type, subject_id)
    values (${action}, 'article', ${id})`;

const json = (value: unknown) => JSON.stringify(value);

/**
 * Every address the essay has had on the live site, oldest release first, and the newest one.
 */
async function liveAddresses(
  sql: Tx,
  id: string,
): Promise<{ all: string[]; latest: string | null }> {
  const rows = await sql<{ slug: string; previous: string[] | null }[]>`
    select s.data ->> 'slug' as slug, s.data -> 'previousSlugs' as previous
    from release_items i
    join releases r on r.id = i.release_id and r.state = 'applied'
    join snapshots s on s.hash = i.after_hash and s.kind = i.kind and s.item_id = i.item_id
    where i.kind = 'article' and i.item_id = ${id}
    order by r.applied_order`;
  return {
    all: rows.flatMap(({ slug, previous }) => [...(previous ?? []), slug]),
    latest: rows.at(-1)?.slug ?? null,
  };
}

/**
 * The old addresses to keep beside the address `next`: those already stored and every one that
 * has been live. A name the essay only had between two releases is never among them.
 */
export function previousAddresses(
  stored: readonly string[],
  everLive: readonly string[],
  next: string,
): string[] {
  return [...new Set([...stored, ...everLive])].filter((address) => address !== next);
}

/** Holds the lock the address trigger takes, so what is free stays free until the commit. */
const lockAddresses = (tx: Tx) =>
  tx`select pg_advisory_xact_lock(hashtextextended('public.articles.slug', 0))`;

type Lengths = { body: number; notes: number[] };

async function storedLengths(tx: Tx, doc: Doc, notes: readonly unknown[]): Promise<Lengths> {
  const [row] = await tx<Lengths[]>`
    select octet_length((${json(doc)}::text::jsonb)::text) as body,
      array(select octet_length(value::text)
        from jsonb_array_elements(${json(notes)}::text::jsonb) with ordinality
        order by ordinality) as notes`;
  assert(row !== undefined && row.notes.length === notes.length, "every note was measured");
  return row;
}

const WORDS: Readonly<Record<string, string>> = {
  slug: "The address",
  title: "The title",
  summary: "The summary",
  tags: "The tags",
  publishedOn: "The date",
  updatedOn: "The update date",
  "session.book": "The book",
  "session.film": "The film",
  "session.game": "The game",
  "session.note": "The session note",
  "share.title": "The share title",
  "share.description": "The share description",
  "share.imageId": "The share image",
  "share.noindex": "The search setting",
};

const SLUG_RULE =
  "The address takes lowercase letters, numbers and single dashes, at most 80 characters, and cannot be index, feed or page.";

function problemOf(path: string, reason: string, keys: readonly string[]): Problem {
  const note = /^notes\[(\d+)\]/.exec(path);
  if (note) {
    const key = keys[Number(note[1])] as string;
    return { path: `notes.${key}`, reason: `The note ${key} ${reason}.` };
  }
  if (path === "notes") return { path, reason: `The notes ${reason}.` };
  if (path === "slug") return { path, reason: SLUG_RULE };
  if (path.startsWith("body")) return { path, reason: `This part of the text ${reason}.` };
  const word = WORDS[path] ?? WORDS[path.replace(/\[\d+\]$/, "")] ?? "This value";
  return { path, reason: `${word} ${reason}.` };
}

type NoteRow = {
  key: string;
  kind: "text" | "source" | "compare";
  sourceKey: string | null;
  content: Inline[] | null;
  payload: Record<string, unknown>;
};

const noteRows = (sql: Tx, id: string) => sql<NoteRow[]>`
  select key, kind, source_key as "sourceKey", text as content, payload
  from article_notes where article_id = ${id} order by key collate "C"`;

type Checked =
  | {
      ok: true;
      fields: EssayFields;
      doc: Doc;
      write: [string, readonly Inline[]][];
      keys: string[];
    }
  | { ok: false; problems: Problem[] };

const blank = <T>(value: T): T | null => (value === "" || value === undefined ? null : value);

const present = (values: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null));

const blanked = <T>(group: T): T =>
  typeof group === "object" && group !== null && !Array.isArray(group)
    ? (Object.fromEntries(Object.entries(group).map(([k, v]) => [k, blank(v)])) as T)
    : group;

/**
 * Checks everything with the parser of the live site, so a ready essay that saves can also be
 * published. A draft may still lack its title, summary and date.
 */
function check(
  { fields, doc, notes }: EssayInput,
  rich: ReadonlySet<string>,
  held: string,
): Checked {
  const problems: Problem[] = [];
  const report = (path: string, reason: string) => problems.push({ path, reason });
  if (typeof fields !== "object" || fields === null) {
    report("fields", "The essay's details could not be read. Reload the page and try again.");
  }
  if (!(notes instanceof Map)) {
    report("notes", "The notes could not be read. Reload the page and try again.");
  }
  if (problems.length > 0) return { ok: false, problems };
  const { state } = fields;
  const kept = state === "withdrawn" && held === "withdrawn";
  if (state !== "draft" && state !== "ready" && !kept) report("state", "Choose draft or ready.");
  const publishedOn = blank(fields.publishedOn);
  const updatedOn = blank(fields.updatedOn);
  const session = blanked(fields.session);
  const share = blanked(fields.share);
  const ready = state === "ready";
  if (ready && !fields.title) report("title", "Add a title before the essay is ready.");
  if (ready && !fields.summary) report("summary", "Add a summary before the essay is ready.");
  if (ready && !publishedOn) report("publishedOn", "Add a date before the essay is ready.");

  const keys: string[] = [];
  const write: [string, readonly Inline[]][] = [];
  const candidates: unknown[] = [];
  const parsedDoc = parseDoc(doc);
  const cited = parsedDoc.ok ? [...citedIn(parsedDoc.doc)].sort() : [];
  if (cited.length > MAX_NOTES) {
    report("notes", `The text cites more than ${MAX_NOTES} notes. Remove some.`);
    return { ok: false, problems };
  }
  for (const key of cited) {
    const content = notes.get(key);
    if (content === undefined && !rich.has(key)) {
      report(`notes.${key}`, `The note ${key} is cited in the text but has no words.`);
      continue;
    }
    if (content !== undefined) write.push([key, content]);
    keys.push(key);
    candidates.push({ key, kind: "text", content: content ?? [{ type: "text", text: "kept" }] });
  }
  if (problems.length > 0) return { ok: false, problems };

  const parsed = parseItem("article", {
    state: "published",
    slug: fields.slug,
    previousSlugs: [],
    title: fields.title === "" ? "Untitled" : fields.title,
    summary: fields.summary === "" ? "None yet." : fields.summary,
    tags: fields.tags,
    publishedOn: publishedOn ?? "1900-01-01",
    ...present({ updatedOn }),
    body: doc,
    notes: candidates,
    sources: [],
    updates: [],
    session: typeof session === "object" && session ? present(session) : session,
    share: typeof share === "object" && share ? present(share) : share,
    projects: [],
  });
  if (!parsed.ok) {
    return { ok: false, problems: parsed.problems.map((p) => problemOf(p.path, p.reason, keys)) };
  }
  assert(parsed.data.state === "published", "the candidate was parsed as published");
  return {
    ok: true,
    fields: { ...fields, publishedOn, updatedOn, session, share },
    doc: parsed.data.body,
    write,
    keys,
  };
}

async function addressProblem(tx: Tx, id: string, slug: string): Promise<Problem | undefined> {
  const [holder] = await tx<{ name: string; current: boolean }[]>`
    select coalesce(nullif(title, ''), slug) as name, slug = ${slug} as current
    from articles where id <> ${id} and (slug = ${slug} or ${slug} = any(previous_slugs))
    order by current desc limit 1`;
  if (!holder) return undefined;
  const reason = holder.current
    ? `"${holder.name}" already uses this address. Choose a different one.`
    : `"${holder.name}" used this address before and visitors are still sent there. Choose a different one.`;
  return { path: "slug", reason };
}

const LOST_PICTURE: Problem = {
  path: "body",
  reason: "A picture in the text is not in your library. Remove it or add it again.",
};

async function holdsEveryPicture(tx: Tx, doc: Doc): Promise<boolean> {
  const named = new Set<string>();
  for (const visit of walk(doc.blocks)) {
    if (visit.kind === "block" && visit.block.type === "image") named.add(visit.block.assetId);
  }
  const ids = [...named].flatMap((id) => idOf(id) ?? []);
  if (ids.length < named.size) return false;
  const [row] = await tx<{ found: number }[]>`
    select count(*)::int as found from media_assets
    where id::text in (select jsonb_array_elements_text(${json(ids)}::text::jsonb))`;
  return row?.found === new Set(ids).size;
}

/** A project may name its essay by address alone, so those links move with a new address. */
async function moveProjectLinks(tx: Tx, id: string, from: string, to: string): Promise<void> {
  await tx`with gone as (
      delete from project_articles
      where article_id = ${id} or (article_id is null and article_slug in (${from}, ${to}))
      returning project_id, position)
    insert into project_articles (project_id, article_slug, article_id, position)
    select project_id, ${to}, ${id}::uuid, min(position) from gone group by project_id`;
}

/**
 * Writes the fields, the text and its notes of one essay, all or nothing. Call it as the `save`
 * of an `action()` route or inside a transaction: it writes only when it answers "saved".
 * Sources, updates and the kind of a note stay as they are.
 */
export async function saveArticle(
  tx: Tx,
  input: EssayInput,
  version: string | null,
): Promise<SaveOutcome<Stored>> {
  const id = idOf(input.id);
  if (!id) return { status: "not_found" };
  if (version === null || !VERSION_PATTERN.test(version)) return UNVERSIONED;
  const [held] = await tx<{ slug: string; previous: string[]; state: string; version: string }[]>`
    select slug, previous_slugs as previous, state, version::text as version
    from articles where id = ${id} for update`;
  if (!held) return { status: "not_found" };
  if (held.version !== version) return { status: "conflict", version: held.version };

  const rich = new Set(
    (await noteRows(tx, id)).filter((note) => note.kind !== "text").map((note) => note.key),
  );
  const checked = check(input, rich, held.state);
  if (!checked.ok) return invalid(checked.problems);
  const { fields, doc, write, keys } = checked;
  const { slug, session, share } = fields;

  const lengths = await storedLengths(
    tx,
    doc,
    write.map(([, content]) => content),
  );
  const problems: Problem[] = lengths.body > MAX_BODY_BYTES ? [TOO_LARGE] : [];
  write.forEach(([key], at) => {
    if ((lengths.notes[at] as number) <= MAX_NOTE_BYTES) return;
    const reason = `The note ${key} is too long to store. Make it shorter.`;
    problems.push({ path: `notes.${key}`, reason });
  });
  if (share.imageId !== null) {
    const image = idOf(share.imageId);
    const [found] = image ? await tx`select 1 from media_assets where id = ${image}` : [];
    if (!found) {
      const reason = "The share image is not in the library. Choose another one.";
      problems.push({ path: "share.imageId", reason });
    }
  }

  if (lengths.body <= MAX_BODY_BYTES && !(await holdsEveryPicture(tx, doc))) {
    problems.push(LOST_PICTURE);
  }

  await lockAddresses(tx);
  const taken = await addressProblem(tx, id, slug);
  if (taken) problems.push(taken);
  if (problems.length > 0) return invalid(problems);

  const live = await liveAddresses(tx, id);
  const others = await tx<{ address: string }[]>`
    select unnest(array_append(previous_slugs, slug)) as address from articles where id <> ${id}`;
  const elsewhere = new Set(others.map((row) => row.address));
  const previous = previousAddresses(held.previous, live.all, slug).filter(
    (address) => !elsewhere.has(address),
  );
  if (previous.length > MAX_PREVIOUS) {
    const reason = `This essay already has ${MAX_PREVIOUS} old addresses. Go back to one of them.`;
    return invalid([{ path: "slug", reason }]);
  }

  if (held.slug !== slug) await moveProjectLinks(tx, id, held.slug, slug);
  const [written] = await tx<{ version: string }[]>`
    update articles set slug = ${slug},
      previous_slugs = array(select jsonb_array_elements_text(${json(previous)}::text::jsonb)),
      title = ${fields.title}, summary = ${fields.summary},
      tags = array(select jsonb_array_elements_text(${json(fields.tags)}::text::jsonb)),
      state = ${fields.state}, published_on = ${fields.publishedOn},
      updated_on = ${fields.updatedOn}, body = ${json(doc)}::text::jsonb,
      seo_title = ${share.title}, seo_description = ${share.description},
      social_asset_id = ${share.imageId}, noindex = ${share.noindex},
      session_book = ${session.book}, session_film = ${session.film},
      session_game = ${session.game}, session_note = ${session.note}
    where id = ${id}
    returning version::text as version`;
  assert(written !== undefined, "the locked essay was updated");

  await tx`delete from article_notes where article_id = ${id}
    and key not in (select jsonb_array_elements_text(${json(keys)}::text::jsonb))`;
  for (const [key, content] of write) {
    await tx`insert into article_notes (article_id, key, kind, text)
      values (${id}, ${key}, 'text', ${json(content)}::text::jsonb)
      on conflict (article_id, key) do update set text = excluded.text`;
  }
  await audit(tx, "article.save", id);
  return { status: "saved", version: written.version, value: { id } };
}

/** A new empty draft at the first of "untitled", "untitled-2" and so on that nobody has used. */
export async function createArticle(tx: Tx): Promise<SaveOutcome<Stored>> {
  await lockAddresses(tx);
  const rows = await tx<{ address: string }[]>`
    select unnest(array_append(previous_slugs, slug)) as address from articles
    union
    select data ->> 'slug' from public_items where kind = 'article'
    union
    select jsonb_array_elements_text(data -> 'previousSlugs') from public_items
    where kind = 'article'`;
  const used = new Set(rows.map((row) => row.address));
  let slug = "untitled";
  for (let next = 2; used.has(slug); next += 1) slug = `untitled-${next}`;
  const [made] = await tx<{ id: string; version: string }[]>`
    insert into articles (slug, body)
    values (${slug}, '{"version": 1, "blocks": []}'::jsonb)
    returning id::text as id, version::text as version`;
  assert(made !== undefined, "the new essay was stored");
  await audit(tx, "article.create", made.id);
  return { status: "saved", version: made.version, value: { id: made.id } };
}

/**
 * Removes the working copy with its notes, sources and updates. The live site keeps the essay
 * until the next release.
 */
export async function removeArticle(
  tx: Tx,
  given: string,
  version: string | null,
): Promise<SaveOutcome<Stored>> {
  const id = idOf(given);
  if (!id) return { status: "not_found" };
  if (version === null || !VERSION_PATTERN.test(version)) return UNVERSIONED;
  const [held] = await tx<{ version: string }[]>`
    select version::text as version from articles where id = ${id} for update`;
  if (held && held.version !== version) return { status: "conflict", version: held.version };
  if (held) {
    await tx`delete from articles where id = ${id}`;
    await audit(tx, "article.remove", id);
  }
  return { status: "saved", version: "removed", value: { id } };
}

type Where = Pick<EssayListItem, "state" | "reason">;

/** Where each essay stands against the live site, "unknown" when it cannot be told. */
async function essayStates(connection: Connection): Promise<(id: string) => Where> {
  try {
    const { snapshots, problems } = await readWorking(connection);
    const rows = await connection.sql<{ id: string; data: object; hash: string }[]>`
      select item_id as id, data, hash from public_items where kind = 'article'`;
    const unread = new Set<string>();
    const live = rows.flatMap(({ id, data, hash }) => {
      try {
        return [toLive("article", id, data, hash)];
      } catch {
        unread.add(id);
        return [];
      }
    });
    const stateOf = itemStates("article", snapshots, live, problems);
    const keys = await connection.sql<{ id: string; key: string }[]>`
      select article_id::text as id, key from article_notes order by key collate "C"`;
    return (id) => {
      if (unread.has(id)) return { state: "unknown" };
      const state = stateOf(id);
      if (state !== "unreadable") return { state };
      const reason = problems
        .filter((problem) => problem.kind === "article" && problem.id === id)
        .map((problem) => {
          const own = keys.filter((note) => note.id === id).map((note) => note.key);
          return problemOf(problem.path, problem.reason, own).reason;
        })
        .join(" ");
      return { state, reason };
    };
  } catch (error) {
    console.error("the essay states could not be read", error instanceof Error && error.name);
    return () => ({ state: "unknown" });
  }
}

/** Where one essay stands against the live site, and why it cannot be read when it cannot. */
export function essayState(
  given: string,
  database: Database = withDatabase,
): Promise<Pick<EssayListItem, "state" | "reason">> {
  return database(async (connection) => {
    assert(connection.role === "owner_admin", "essays must be read as owner_admin");
    const where = await essayStates(connection);
    return where(idOf(given) ?? "");
  });
}

/** Every essay, undated drafts first and then the newest date, each with its true state. */
export function listArticles(database: Database = withDatabase): Promise<EssayListItem[]> {
  return database(async (connection) => {
    assert(connection.role === "owner_admin", "essays must be read as owner_admin");
    const rows = await connection.sql<Omit<EssayListItem, "state" | "reason">[]>`
      select id::text as id, version::text as version, title, slug,
        published_on::text as "publishedOn", tags, state as status
      from articles
      order by published_on desc nulls first, updated_at desc, articles.id`;
    const where = await essayStates(connection);
    return rows.map((row) => ({ ...row, ...where(row.id) }));
  });
}

type EssayRow = Omit<EssayFields, "session" | "share"> & {
  version: string;
  previousSlugs: string[];
  body: unknown;
  book: string | null;
  film: string | null;
  game: string | null;
  note: string | null;
  shareTitle: string | null;
  description: string | null;
  imageId: string | null;
  noindex: boolean;
};

type SourceRow = Omit<ArticleSource, "lines"> & { start: number | null; end: number | null };

/** One essay with everything that can be edited, or null when there is none. */
export function readArticle(
  given: string,
  database: Database = withDatabase,
): Promise<Essay | null> {
  return database(async (connection) => {
    assert(connection.role === "owner_admin", "essays must be read as owner_admin");
    const id = idOf(given);
    if (!id) return null;
    const found = await connection.sql.begin(
      "isolation level repeatable read read only",
      async (sql) => {
        const [row] = await sql<EssayRow[]>`
          select version::text as version, slug, previous_slugs as "previousSlugs", title,
            summary, tags, state, published_on::text as "publishedOn",
            updated_on::text as "updatedOn", body, session_book as book, session_film as film,
            session_game as game, session_note as note, seo_title as "shareTitle",
            seo_description as description, social_asset_id::text as "imageId", noindex
          from articles where id = ${id}`;
        if (!row) return null;
        const notes = await noteRows(sql, id);
        const sources = await sql<SourceRow[]>`
          select key, owner, repo, commit, path, line_start as start, line_end as end, label,
            is_primary as primary
          from article_sources where article_id = ${id} order by key collate "C"`;
        const live = await liveAddresses(sql, id);
        return { row, notes: [...notes], sources: [...sources], liveSlug: live.latest };
      },
    );
    if (!found) return null;
    const { row, notes, sources, liveSlug } = found;
    const { version, previousSlugs, body, book, film, game, note, ...rest } = row;
    const { shareTitle, description, imageId, noindex, ...fields } = rest;
    const parsed = parseDoc(body);
    if (!parsed.ok) throw new UnreadableItem("article", id, fields.title, parsed.problems);
    return {
      id,
      version,
      previousSlugs,
      liveSlug,
      fields: {
        ...fields,
        session: { book, film, game, note },
        share: { title: shareTitle, description, imageId, noindex },
      },
      doc: parsed.doc,
      notes: new Map(
        notes.flatMap(({ key, content }) => (content === null ? [] : [[key, content]])),
      ),
      richNotes: notes.flatMap(({ key, kind, sourceKey, payload }) =>
        kind === "text" ? [] : [{ key, kind, sourceKey, payload }],
      ),
      sources: sources.map(({ start, end, ...source }) =>
        start === null || end === null ? source : { ...source, lines: { start, end } },
      ),
    };
  });
}
