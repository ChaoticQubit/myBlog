import assert from "node:assert/strict";

export type PrerenderManifest = {
  routes: Record<string, { dataRoute?: string | null }>;
  dynamicRoutes: Record<string, { fallback: unknown }>;
};

/**
 * True when a page pattern such as "/writing/[slug]" has at least one
 * prerendered file.
 */
export function dynamicCovered(page: string, routes: readonly string[]): boolean {
  const pattern = page
    .split("/")
    .map((part) => {
      if (/^\[\.\.\.[a-zA-Z]+\]$/.test(part)) return "[a-z0-9_/-]+";
      return /^\[[a-zA-Z]+\]$/.test(part) ? "[a-z0-9_-]+" : part;
    })
    .join("/");
  return routes.some((route) => new RegExp(`^${pattern}$`).test(route));
}

/**
 * Fails unless every page is accounted for. A dynamic page with no file is
 * accepted only when Next.js lists it with fallback false, meaning its
 * generateStaticParams returned nothing and the pattern can serve no URL.
 * A page route Next.js says it prerendered must have a file. A route
 * handler such as /sitemap.xml has a null dataRoute, emits no HTML and has no
 * inline script to hash, so it is skipped.
 */
export function assertPrerendered(
  pages: readonly string[],
  found: readonly string[],
  manifest: PrerenderManifest,
): void {
  for (const route of Object.keys(manifest.routes)) {
    if (route === "/_global-error") continue;
    if (manifest.routes[route]?.dataRoute === null) continue;
    assert.ok(found.includes(route), `${route} is in the prerender manifest but has no file`);
  }
  for (const page of pages) {
    if (page === "/_global-error" || found.includes(page)) continue;
    if (page.includes("[")) {
      if (dynamicCovered(page, found)) continue;
      const empty = manifest.dynamicRoutes[page]?.fallback === false;
      assert.ok(empty, `${page} is not prerendered; its inline scripts cannot be hashed`);
      continue;
    }
    assert.fail(`${page} is not prerendered; its inline scripts cannot be hashed`);
  }
}
