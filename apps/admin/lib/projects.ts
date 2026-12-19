import assert from "node:assert/strict";
import { RESERVED_SLUGS } from "@myblog/content/reserved";
import type { Connection } from "@myblog/db/client";
import { cleanText, MAX_POSITION } from "./github-sync.ts";

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SLUG = 80;
const MAX_TITLE = 120;
const MAX_SUMMARY = 500;

export type ProjectRow = {
  id: number;
  slug: string;
  position: number;
  hidden: boolean;
  featured: boolean;
  titleOverride: string | null;
  summaryOverride: string | null;
  repoName: string | null;
  repoDescription: string | null;
  repoUrl: string | null;
  visibility: string | null;
  lastVerifiedAt: string | null;
};

export type CurateInput = {
  id: unknown;
  slug: unknown;
  position: unknown;
  hidden: unknown;
  featured?: unknown;
  titleOverride: unknown;
  summaryOverride: unknown;
};

export type CurateResult = { ok: true } | { ok: false; reason: string };

/**
 * Reads a checkbox value: absent, empty or "false" is off, "on" or "true" is on.
 * Any other value is refused, so a forged field cannot be read as a choice.
 */
export function parseFeatured(
  value: unknown,
): { ok: true; value: boolean } | { ok: false; reason: string } {
  if (value === undefined || value === null || value === "" || value === "false") {
    return { ok: true, value: false };
  }
  if (value === "on" || value === "true") return { ok: true, value: true };
  return { ok: false, reason: "featured must be on or off" };
}

/** Every project with its repository, in site order, for the curation page. */
export async function listProjects(connection: Connection): Promise<ProjectRow[]> {
  assert(connection.role === "owner_admin", "curation must run as owner_admin");
  const rows = await connection.sql<
    {
      id: string;
      slug: string;
      position: number;
      hidden: boolean;
      featured: boolean;
      title_override: string | null;
      summary_override: string | null;
      name: string | null;
      description: string | null;
      html_url: string | null;
      observed_visibility: string | null;
      last_verified_at: string | null;
    }[]
  >`select p.id::text as id, p.slug, p.position, p.hidden, p.featured, p.title_override, p.summary_override,
      r.name, r.description, r.html_url, r.observed_visibility, r.last_verified_at::text as last_verified_at
    from projects p left join repositories r on r.id = p.repository_id
    order by p.position, p.id`;
  return rows.map((row) => ({
    id: Number(row.id),
    slug: row.slug,
    position: row.position,
    hidden: row.hidden,
    featured: row.featured,
    titleOverride: row.title_override,
    summaryOverride: row.summary_override,
    repoName: row.name,
    repoDescription: row.description,
    repoUrl: row.html_url,
    visibility: row.observed_visibility,
    lastVerifiedAt: row.last_verified_at,
  }));
}

/**
 * Validates and applies one curation form. Slug, order, visibility, the featured flag and the two overrides
 * are the only fields it can change; the repository link is never touched. A taken slug
 * is reported, not thrown. The change and its audit event are written together.
 */
export async function curateProject(
  connection: Connection,
  input: CurateInput,
): Promise<CurateResult> {
  assert(connection.role === "owner_admin", "curation must run as owner_admin");
  const id = Number(input.id);
  if (!Number.isSafeInteger(id) || id < 1) return { ok: false, reason: "unknown project" };
  const slug = typeof input.slug === "string" ? input.slug.trim() : "";
  if (!SLUG_PATTERN.test(slug) || slug.length > MAX_SLUG) {
    return { ok: false, reason: "slug must be lower case words joined by hyphens" };
  }
  if (RESERVED_SLUGS.has(slug)) return { ok: false, reason: "that slug is reserved" };
  const position = typeof input.position === "string" ? Number(input.position) : Number.NaN;
  if (!Number.isInteger(position) || position < 0 || position > MAX_POSITION) {
    return { ok: false, reason: `position must be 0 to ${MAX_POSITION}` };
  }
  const hidden = input.hidden === "on" || input.hidden === "true";
  const parsedFeatured = parseFeatured(input.featured);
  if (!parsedFeatured.ok) return parsedFeatured;
  const featured = parsedFeatured.value;
  const title = cleanText(input.titleOverride, MAX_TITLE);
  const summary = cleanText(input.summaryOverride, MAX_SUMMARY);
  try {
    return await connection.sql.begin(async (tx) => {
      const changed = await tx`update projects set slug = ${slug}, position = ${position},
        hidden = ${hidden}, featured = ${featured}, title_override = ${title}, summary_override = ${summary}
        where id = ${id}`;
      if (changed.count !== 1) return { ok: false as const, reason: "unknown project" };
      await tx`insert into audit_events (action, subject_type, subject_id, detail)
        values ('project.curate', 'project', ${String(id)},
          ${JSON.stringify({ slug, position, hidden, featured })}::jsonb)`;
      return { ok: true as const };
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      return { ok: false, reason: "that slug is already used by another project" };
    }
    throw error;
  }
}
