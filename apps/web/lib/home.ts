import assert from "node:assert/strict";
import type { Profile } from "@myblog/content/about";
import { calendarDay } from "@myblog/content/frontmatter";
import type { ContentSet } from "@myblog/content/load";
import type { Essay } from "@myblog/ui/EssayList";
import { MAX_REFERENCES } from "@myblog/ui/lib/numbering";
import type { SiteLinks } from "@myblog/ui/Notebook";
import type { PublicProject } from "./data";

const SITE_NAME = "armansinghal.com";
const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);
const LINKEDIN_HOSTS = new Set(["linkedin.com", "www.linkedin.com"]);

export type HomeIntro = { name: string; bio: string; links: SiteLinks };

function hostOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.hostname : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The name, short bio and links of the home page, taken from the profile.
 * A missing name falls back to the site name and a missing bio to nothing.
 * GitHub and LinkedIn handles are matched by exact host; the contact link
 * is added only when the contact page has something to show.
 */
export function buildHome(profile: Profile, hasContact: boolean): HomeIntro {
  const links: SiteLinks = {};
  for (const handle of profile.handles) {
    const host = hostOf(handle.url);
    if (host === undefined) continue;
    if (GITHUB_HOSTS.has(host) && links.github === undefined) links.github = handle.url;
    if (LINKEDIN_HOSTS.has(host) && links.linkedin === undefined) links.linkedin = handle.url;
  }
  if (hasContact) links.contact = "/contact";
  return { name: profile.name ?? SITE_NAME, bio: profile.shortBio ?? "", links };
}

/**
 * Published essays as home page entries. An essay without a date is left out,
 * because the home page orders and prints by date.
 */
export function essaysForHome(set: ContentSet): Essay[] {
  const essays: Essay[] = [];
  for (const { front } of set.published) {
    if (front.date === undefined) continue;
    const date = calendarDay(front.date);
    assert.match(date, /^\d{4}-\d{2}-\d{2}$/, "essay date must be a calendar day");
    const tag = front.tags[0];
    const projectSlug = front.projects[0];
    essays.push({
      slug: front.slug,
      title: front.title,
      summary: front.summary,
      date,
      ...(tag === undefined ? {} : { tag }),
      ...(projectSlug === undefined ? {} : { projectSlug }),
    });
  }
  return essays;
}

/**
 * The projects the home page shows: featured ones first, then the rest, each group
 * in the owner order it arrives in, cut to the number the home page numbers.
 * The input is not changed.
 */
export function homeProjects(projects: readonly PublicProject[]): PublicProject[] {
  const featured = projects.filter((project) => project.featured);
  const rest = projects.filter((project) => !project.featured);
  return [...featured, ...rest].slice(0, MAX_REFERENCES);
}
