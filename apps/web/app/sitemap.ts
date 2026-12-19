import { join } from "node:path";
import { loadProfile } from "@myblog/content/about";
import { calendarDay } from "@myblog/content/frontmatter";
import { loadEssays } from "@myblog/content/load";
import { loadResume } from "@myblog/content/resume";
import { loadUnfinished } from "@myblog/content/unfinished";
import type { MetadataRoute } from "next";
import { readContactLinks } from "../lib/contact-links";
import { loadProjects } from "../lib/data";
import { absoluteUrl, realDataSource } from "../lib/site";
import { hasAbout, hasContact } from "./profile-views";

export const dynamic = "force-static";

const REPO_ROOT = join(process.cwd(), "..", "..");

type Entry = MetadataRoute.Sitemap[number];

/**
 * Lists only canonical public pages that answer 200. A page that renders
 * notFound without its content, or that would show local fixture fallbacks,
 * is left out.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const options = { root: REPO_ROOT, env: process.env };
  const essays = loadEssays(options).published;
  const profile = loadProfile(options);
  const real = realDataSource(process.env);
  const paths = ["/", "/writing", "/privacy"];
  if (hasAbout(profile)) paths.push("/about");
  if (hasContact(profile, await readContactLinks(process.env))) paths.push("/contact");
  if (loadResume(options) !== undefined) paths.push("/resume");
  if (loadUnfinished(options).published.length > 0) paths.push("/unfinished");
  if (real) {
    paths.push("/projects", "/shelf");
    for (const project of await loadProjects()) paths.push(`/projects/${project.slug}`);
  }
  const pages: Entry[] = paths.map((path) => ({ url: absoluteUrl(path) }));
  const writing: Entry[] = essays.map(({ front }) => {
    const day = front.updated ?? front.date;
    return {
      url: absoluteUrl(`/writing/${front.slug}`),
      ...(day === undefined ? {} : { lastModified: calendarDay(day) }),
    };
  });
  return [...pages, ...writing];
}
