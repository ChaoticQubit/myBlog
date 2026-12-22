import type { Connection } from "@myblog/db/client";
import { assetsOf, type ItemProblem, titleOf } from "./diff";
import type { ItemKind, Snapshot } from "./kinds";
import { parseItem } from "./parse";
import { parseSiteDesign, parseSiteFeatures, parseSiteIdentity, SITE_KEYS } from "./settings";

export type OwnerDb = Pick<Connection, "sql">;

export type Working = {
  readonly snapshots: Snapshot[];
  readonly problems: ItemProblem[];
};

type Sql = Parameters<Parameters<OwnerDb["sql"]["begin"]>[1]>[0];
type Row = Record<string, unknown>;

const UTC = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const compact = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== null && value !== undefined),
  );

class Collector implements Working {
  readonly snapshots: Snapshot[] = [];
  readonly problems: ItemProblem[] = [];

  report(kind: ItemKind, id: string, data: object, path: string, reason: string): void {
    this.problems.push({ kind, id, title: titleOf(kind, id, data), path, reason });
  }

  add(kind: ItemKind, id: string, data: Row): void {
    const parsed = parseItem(kind, data);
    if (parsed.ok) {
      this.snapshots.push({ kind, id, data: parsed.data } as Snapshot);
      return;
    }
    for (const { path, reason } of parsed.problems) this.report(kind, id, data, path, reason);
  }
}

/**
 * The rule of the public_projects view: not hidden, not withdrawn, and no repository or a public one.
 */
const visibleProjects = (sql: Sql) => sql`
  select p.id, p.slug, p.title_override, p.summary_override, p.description, p.public_status,
    p.position, p.featured, p.demo_url, p.links, r.name, r.description as repository_summary,
    r.html_url, r.language, r.topics
  from projects p
  left join repositories r on r.id = p.repository_id
  where not p.hidden
    and p.withdrawn_at is null
    and (p.repository_id is null or r.observed_visibility = 'public')`;

function sourceOf({ start, end, ...source }: Row): Row {
  return start === null ? source : { ...source, lines: { start, end } };
}

function noteOf({ key, kind, sourceKey, content, payload }: Row): Row {
  return { ...(payload as Row), ...compact({ sourceKey, content }), key, kind };
}

async function readArticles(sql: Sql, out: Collector): Promise<void> {
  const rows = await sql<Row[]>`
    with visible as (${visibleProjects(sql)})
    select a.id::text as id, a.state, a.slug, a.previous_slugs as "previousSlugs",
      case when a.state = 'ready' then jsonb_build_object(
        'title', a.title,
        'summary', a.summary,
        'tags', a.tags,
        'publishedOn', a.published_on::text,
        'updatedOn', a.updated_on::text,
        'body', a.body,
        'session', jsonb_build_object('book', a.session_book, 'film', a.session_film,
          'game', a.session_game, 'note', a.session_note),
        'share', jsonb_build_object('title', a.seo_title, 'description', a.seo_description,
          'imageId', a.social_asset_id::text, 'noindex', a.noindex),
        'sources', (select coalesce(jsonb_agg(jsonb_build_object('key', s.key, 'owner', s.owner,
            'repo', s.repo, 'commit', s.commit, 'path', s.path, 'start', s.line_start,
            'end', s.line_end, 'label', s.label, 'primary', s.is_primary)
            order by s.key collate "C"), '[]')
          from article_sources s where s.article_id = a.id),
        'notes', (select coalesce(jsonb_agg(jsonb_build_object('key', n.key, 'kind', n.kind,
            'sourceKey', n.source_key, 'content', n.text, 'payload', n.payload)
            order by n.key collate "C"), '[]')
          from article_notes n where n.article_id = a.id),
        'updates', (select coalesce(jsonb_agg(jsonb_build_object('key', u.key,
            'date', u.on_date::text, 'blockId', u.block_id, 'kind', u.kind,
            'previous', u.previous, 'current', u.current, 'reason', u.reason, 'links', u.links)
            order by u.on_date, u.key collate "C"), '[]')
          from article_updates u where u.article_id = a.id),
        'projects', (select coalesce(jsonb_agg(v.slug order by v.position, v.slug collate "C"), '[]')
          from visible v
          where exists (select from project_articles pa where pa.project_id = v.id
            and (pa.article_id = a.id or (pa.article_id is null and pa.article_slug = a.slug))))
      ) end as text
    from articles a
    where a.state in ('ready', 'withdrawn')
    order by a.slug collate "C"`;
  for (const { id, state, slug, previousSlugs, text } of rows) {
    if (state === "withdrawn") {
      out.add("article", String(id), { state, slug, previousSlugs });
      continue;
    }
    const fields = text as Row;
    out.add("article", String(id), {
      ...compact(fields),
      state: "published",
      slug,
      previousSlugs,
      session: compact(fields.session as Row),
      share: compact(fields.share as Row),
      sources: (fields.sources as Row[]).map(sourceOf),
      notes: (fields.notes as Row[]).map(noteOf),
      updates: (fields.updates as Row[]).map(compact),
    });
  }
}

async function readUnfinished(sql: Sql, out: Collector): Promise<void> {
  const rows = await sql<Row[]>`
    with visible as (${visibleProjects(sql)})
    select n.id::text as id, n.slug, n.title, n.question, n.status,
      n.last_touched::text as "lastTouched", n.next_experiment as "nextExperiment", n.evidence,
      v.slug as project, n.body
    from notes_unfinished n
    left join visible v on v.slug = n.project_slug
    where n.published
    order by n.slug collate "C"`;
  for (const { id, ...data } of rows) out.add("unfinished", String(id), compact(data));
}

function isHttps(url: string): boolean {
  return !/\s/.test(url) && URL.parse(url)?.protocol === "https:";
}

/** The public site has always dropped a project link that is not https. */
function httpsLinks(links: unknown): unknown {
  if (!Array.isArray(links)) return links;
  return links.filter((link: unknown) => {
    const url = (link as { url?: unknown } | null)?.url;
    return typeof url !== "string" || isHttps(url);
  });
}

async function readProjects(sql: Sql, out: Collector): Promise<void> {
  const rows = await sql<Row[]>`
    with visible as (${visibleProjects(sql)})
    select id::text as id, slug, coalesce(title_override, name, slug) as title,
      nullif(coalesce(summary_override, repository_summary), '') as summary,
      nullif(description, '') as description, public_status as status, position as "order",
      featured, demo_url as "demoUrl", html_url as "repositoryUrl",
      nullif(language, '') as language, coalesce(topics, '{}') as topics, links
    from visible
    order by position, visible.id`;
  for (const { id, links, ...data } of rows) {
    out.add("project", String(id), { ...compact(data), links: httpsLinks(links) });
  }
}

async function readShelf(sql: Sql, out: Collector): Promise<void> {
  const rows = await sql<Row[]>`
    select id::text as id, kind, title, nullif(creator, '') as creator, nullif(url, '') as url,
      nullif(note, '') as note, started_on::text as "startedOn",
      finished_on::text as "finishedOn", position as "order"
    from media_entries
    where not private
    order by position, started_on desc nulls last, media_entries.id desc`;
  for (const { id, ...data } of rows) out.add("shelf", String(id), compact(data));
}

async function readResume(sql: Sql, out: Collector): Promise<void> {
  const rows = await sql<Row[]>`
    select id::text as id, kind, title, organization, start_date as start, end_date as end,
      description, evidence, position as "order",
      to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD') as "updatedOn"
    from resume_entries
    order by position, resume_entries.id`;
  for (const { id, ...data } of rows) out.add("resume", String(id), compact(data));
}

/**
 * The rule of the active_resume_pdf view, and the upload check the admin demands before activation.
 */
async function readResumePdf(sql: Sql, out: Collector): Promise<void> {
  const rows = await sql<{ sha256: string; sanitized: boolean }[]>`
    select sha256, sanitized from resume_pdfs
    where active and approved_at is not null and approved_at <= now()`;
  for (const { sha256, sanitized } of rows) {
    if (sanitized) out.add("resume_pdf", "resume_pdf", { blob: sha256 });
    else {
      const reason = "did not pass the upload check; delete it and upload it again";
      out.report("resume_pdf", "resume_pdf", {}, "", reason);
    }
  }
}

async function readProfile(sql: Sql, out: Collector): Promise<void> {
  const rows = await sql<Row[]>`
    select name, short_bio as "shortBio", long_bio as "longBio", handles, body from profile`;
  for (const data of rows) out.add("profile", "profile", compact(data));
}

async function readContacts(sql: Sql, out: Collector): Promise<void> {
  const rows = await sql<Row[]>`
    select id::text as id, kind, label, url, position as "order"
    from contact_links
    where public
    order by position, contact_links.id`;
  for (const { id, ...data } of rows) out.add("contact", String(id), data);
}

/** The rule of the public_persona_facts view. */
async function readFacts(sql: Sql, out: Collector): Promise<void> {
  const rows = await sql<Row[]>`
    select id::text as id, label, body, nullif(source, '') as source,
      to_char(effective_from at time zone 'UTC', ${UTC}) as "effectiveFrom",
      to_char(least(effective_to, expires_at) at time zone 'UTC', ${UTC}) as "effectiveTo"
    from persona_facts
    where audience = 'public'
      and approved_at is not null and approved_at <= now()
      and revoked_at is null
      and (expires_at is null or expires_at > now())
      and (effective_from is null or effective_from <= now())
      and (effective_to is null or effective_to > now())
    order by persona_facts.id`;
  for (const { id, ...data } of rows) out.add("fact", String(id), compact(data));
}

async function readVoice(sql: Sql, out: Collector): Promise<void> {
  const rows = await sql<Row[]>`
    select voice, style_examples as "styleExamples", boundaries
    from persona_versions
    where published`;
  for (const data of rows) out.add("voice", "voice", data);
}

async function readPages(sql: Sql, out: Collector): Promise<void> {
  const rows = await sql<Row[]>`select slug, title, body from pages order by slug collate "C"`;
  for (const data of rows) out.add("page", String(data.slug), data);
}

/** Only an image that a snapshot already read points at is published. */
async function readAssets(sql: Sql, out: Collector): Promise<void> {
  const used = new Set(out.snapshots.flatMap(assetsOf).map((use) => use.assetId));
  const rows = await sql<Row[]>`
    select m.id::text as id, m.alt, m.caption,
      (select coalesce(jsonb_agg(jsonb_build_object(
          'width', v.width, 'height', v.height, 'blob', v.blob_hash) order by v.width), '[]')
        from media_variants v where v.asset_id = m.id) as variants
    from media_assets m
    order by m.id`;
  for (const { id, ...data } of rows) {
    if (used.has(String(id))) out.add("asset", String(id), compact(data));
  }
}

async function readSite(sql: Sql, out: Collector): Promise<void> {
  const rows = await sql<{ key: string; public: boolean; value: unknown }[]>`
    select key, public, case when public then value end as value
    from settings
    where key in ${sql(Object.values(SITE_KEYS))}`;
  const stored = new Map<string, unknown>();
  let sound = true;
  const report = (key: string, path: string, reason: string) => {
    sound = false;
    out.report("site", "site", {}, path === "" ? key : `${key}.${path}`, reason);
  };
  for (const row of rows) {
    if (row.public) stored.set(row.key, row.value);
    else report(row.key, "", "is stored as private, so it cannot be published");
  }
  const identity = parseSiteIdentity(stored.get(SITE_KEYS.identity));
  const design = parseSiteDesign(stored.get(SITE_KEYS.design));
  const features = parseSiteFeatures(stored.get(SITE_KEYS.features));
  for (const [key, result] of [
    [SITE_KEYS.identity, identity],
    [SITE_KEYS.design, design],
    [SITE_KEYS.features, features],
  ] as const) {
    if (!result.ok) for (const { path, reason } of result.problems) report(key, path, reason);
  }
  if (sound && identity.ok && design.ok && features.ok) {
    out.add("site", "site", { ...identity.data, ...design.data, features: features.data });
  }
}

const READERS = [
  readArticles,
  readUnfinished,
  readProjects,
  readShelf,
  readResume,
  readResumePdf,
  readProfile,
  readContacts,
  readFacts,
  readVoice,
  readPages,
  readSite,
  readAssets,
];

/**
 * Reads everything the working copy would publish, as one moment in time. This is the privacy
 * boundary: whatever it returns becomes public. An item that cannot be published is a problem.
 */
export async function readWorking(db: OwnerDb): Promise<Working> {
  const out = new Collector();
  await db.sql.begin("isolation level repeatable read read only", async (sql) => {
    for (const read of READERS) await read(sql, out);
  });
  return out;
}
