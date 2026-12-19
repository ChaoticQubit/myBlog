import assert from "node:assert/strict";
import { connect, type Env } from "@myblog/db/client";

export type ProjectLink = { label: string; url: string };

export type PublicProject = {
  slug: string;
  title: string;
  summary: string | null;
  description: string | null;
  status: string;
  position: number;
  featured: boolean;
  demoUrl: string | null;
  repositoryUrl: string | null;
  language: string | null;
  topics: string[];
  links: ProjectLink[];
};

type ViewRow = {
  slug: string;
  title: string;
  summary: string | null;
  description: string | null;
  public_status: string;
  position: number;
  featured: boolean;
  demo_url: string | null;
  links: unknown;
  repository_url: string | null;
  language: string | null;
  topics: string[] | null;
};

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_SLUG = 80;
const STATUSES = ["active", "maintained", "paused", "archived"];

/** Returns the URL when it is a well-formed https URL, else null. Anything else is never linked. */
export function httpsOnly(value: unknown): string | null {
  if (typeof value !== "string" || value === "" || /\s/.test(value)) return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

function safeLinks(value: unknown): ProjectLink[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { label, url } = entry as Record<string, unknown>;
    const href = httpsOnly(url);
    return href !== null && typeof label === "string" && label.trim() !== ""
      ? [{ label: label.trim(), url: href }]
      : [];
  });
}

/** Turns one `public_projects` row into a project, dropping every non-https link. */
export function toProject(row: ViewRow): PublicProject {
  assert(SLUG.test(row.slug) && row.slug.length <= MAX_SLUG, `bad project slug ${row.slug}`);
  assert(STATUSES.includes(row.public_status), `bad project status ${row.public_status}`);
  return {
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    description: row.description,
    status: row.public_status,
    position: row.position,
    featured: row.featured,
    demoUrl: httpsOnly(row.demo_url),
    repositoryUrl: httpsOnly(row.repository_url),
    language: row.language,
    topics: row.topics ?? [],
    links: safeLinks(row.links),
  };
}

function ordered(projects: PublicProject[]): PublicProject[] {
  const sorted = [...projects].sort((a, b) => a.position - b.position);
  assert.equal(new Set(sorted.map((p) => p.slug)).size, sorted.length, "project slugs are unique");
  return sorted;
}

async function fromView(env: Env): Promise<PublicProject[]> {
  const { sql, close } = connect("web_reader", env);
  try {
    const rows = await sql<ViewRow[]>`
      select slug, title, summary, description, public_status, position, demo_url, links,
             repository_url, language, topics, featured
      from public.public_projects
      order by position, id`;
    return ordered(rows.map(toProject));
  } finally {
    await close();
  }
}

/**
 * Mirrors the `public_projects` view for the synthetic fixtures: a hidden,
 * withdrawn, private or unverified repository never appears.
 */
async function fromFixtures(env: Env): Promise<PublicProject[]> {
  assert.notEqual(env.VERCEL_ENV, "production", "fixtures must not be used in a production build");
  const { projectRows } = await import("../../../fixtures/projects");
  const rows = projectRows
    .filter(
      (row) =>
        !row.hidden &&
        !row.withdrawn &&
        (row.repositoryName === null || row.observedVisibility === "public"),
    )
    .map((row) =>
      toProject({
        slug: row.slug,
        title: row.titleOverride ?? row.repositoryName ?? row.slug,
        summary: row.summary,
        description: row.description,
        public_status: row.publicStatus,
        position: row.position,
        featured: row.featured,
        demo_url: row.demoUrl,
        links: row.links,
        repository_url: row.repositoryName
          ? `https://github.com/example/${row.repositoryName}`
          : null,
        language: null,
        topics: [],
      }),
    );
  return ordered(rows);
}

/**
 * Reads the curated public projects at build time through `public_projects` as
 * `web_reader`. `MYBLOG_CONTENT=fixtures`, or no database URL outside a
 * production build, uses `fixtures/projects.ts`; a production build without
 * `DATABASE_URL_WEB_READER` throws.
 */
export async function loadProjects(env: Env = process.env): Promise<PublicProject[]> {
  const source = env.MYBLOG_CONTENT;
  if (source !== undefined && source !== "" && source !== "fixtures") {
    throw new Error(`MYBLOG_CONTENT must be "fixtures" or unset, not ${source}`);
  }
  const url = env.DATABASE_URL_WEB_READER ?? "";
  if (source === "fixtures") return fromFixtures(env);
  if (url === "") {
    if (env.VERCEL_ENV === "production") {
      throw new Error("DATABASE_URL_WEB_READER is required in a production build");
    }
    return fromFixtures(env);
  }
  return fromView(env);
}
