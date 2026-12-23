import { existsSync } from "node:fs";
import { join } from "node:path";
import type { FeatureId } from "@myblog/site/features";
import { indexSite as indexRelease, type SiteIndex } from "@myblog/site/pages/site";
import type { Site } from "@myblog/site/pages/views";
import { loadSite, type SiteData, SiteDataError } from "@myblog/site/site-data";

/**
 * Where the site data step writes, inside the app folder. Next runs the config, the build and the
 * server with that folder as the working directory.
 */
export function sitePaths(app: string) {
  const folder = join(app, ".site");
  return {
    folder,
    data: join(folder, "site.json"),
    accent: join(folder, "accent.css"),
    media: join(app, "public", "media"),
    resume: join(app, "public", "resume.pdf"),
  };
}

/**
 * Reads the written data once per process. The path names the folder in the code, so the bundler
 * traces that folder and not the whole project.
 */
function once<T>(read: (data: SiteData) => T): () => T {
  const kept = new Map<string, { readonly value: T }>();
  return () => {
    const path = join(process.cwd(), ".site", "site.json");
    const found = kept.get(path);
    if (found) return found.value;
    if (!existsSync(join(process.cwd(), ".site", "site.json"))) {
      throw new SiteDataError(
        `The site data step has not run: ${path} is missing. Run bun scripts/site-data.ts in apps/web.`,
      );
    }
    const value = read(loadSite(path));
    kept.set(path, { value });
    return value;
  };
}

/**
 * The release sorted for `next.config.ts`, without the highlighter.
 */
export const indexSite: () => SiteIndex | undefined = once(indexRelease);

const opening = once(async (data) => {
  const { openSite: open } = await import("@myblog/site/pages/views");
  return open(data);
});

/**
 * The release with its code coloured, for pages and routes.
 */
export function openSite(): Promise<Site | undefined> {
  try {
    return opening();
  } catch (error) {
    return Promise.reject(error);
  }
}

/**
 * A bare 404 for the API of a feature the released site was built without, as for its pages.
 * A feature switched off after the build is the database's answer to give.
 */
export function goneFromBuild(feature: FeatureId): Response | undefined {
  return indexSite()?.on(feature) === false ? new Response(null, { status: 404 }) : undefined;
}
