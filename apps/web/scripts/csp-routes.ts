import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { THEME_BOOTSTRAP_CSP_SOURCE } from "@myblog/ui/lib/theme-bootstrap";
import { buildCustomRoute } from "next/dist/lib/build-custom-route";

export type PrerenderManifest = {
  routes: Record<string, { dataRoute?: string | null; initialRevalidateSeconds?: number | false }>;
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
    assert.ok(
      typeof manifest.routes[route]?.initialRevalidateSeconds !== "number",
      `${route} is revalidated at run time; its new scripts would not match its policy`,
    );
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

export type Hashes = Record<string, string[]>;

type Header = { key: string; value: string };
type Rule = { source: string; headers: Header[] };
type BuiltRule = Rule & { regex: string };

export type RoutesManifest = {
  version: number;
  caseSensitive: boolean;
  headers: BuiltRule[];
  onMatchHeaders?: BuiltRule[];
};

const CSP = "Content-Security-Policy";
const NOT_FOUND = "/_not-found";
const UNKNOWN_PATHS = ["/no-such-page", "/writing/no-such-page", "/api/no-such-route"];
const SAFE_ROUTE = /^\/(?:[a-z0-9_-]+(?:\/[a-z0-9_-]+)*)?$/;

export const API_ROUTES = ["/api/search", "/api/chat"] as const;
export const API_POLICY = "default-src 'none'; frame-ancestors 'none'";
export const PAGES_SOURCE = `/:path((?!(?:${API_ROUTES.map((route) => route.slice(1)).join("|")})$).*)`;

export function policy(hashes: readonly string[]): string {
  return [
    "default-src 'self'",
    `script-src 'self' ${THEME_BOOTSTRAP_CSP_SOURCE} ${hashes.join(" ")}`.trim(),
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "frame-src https://www.youtube-nocookie.com https://player.vimeo.com",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
}

function rule(source: string, value: string): Rule {
  return { source, headers: [{ key: CSP, value }] };
}

/**
 * The rules next.config.ts emits. No page hash exists during the build, so
 * every page gets the policy without any until writeCsp replaces that rule.
 * A build that skips that step blocks inline scripts instead of allowing them.
 */
export function configCspRules(): Rule[] {
  return [...API_ROUTES.map((route) => rule(route, API_POLICY)), rule(PAGES_SOURCE, policy([]))];
}

/**
 * Maps a prerendered file such as "/writing/a.html" to its URL path.
 */
export function routeOf(file: string): string {
  const route = file.slice(0, -".html".length).replace(/\/index$/, "") || "/";
  assert.match(route, SAFE_ROUTE, `unsupported route name ${route}`);
  return route;
}

/**
 * Returns the sha256 CSP source of every inline script in a page. Fails on
 * inline styles, style attributes and event handler attributes, because the
 * policy permits none of them. Reads real elements, not text that looks like one.
 */
export function inlineScriptHashes(file: string, html: string): string[] {
  const blocked: string[] = [];
  const bodies: string[] = [];
  new HTMLRewriter()
    .on("*", {
      element(element) {
        if (element.tagName === "style") blocked.push("inline <style> is blocked by style-src");
        for (const [name] of element.attributes) {
          if (name === "style") blocked.push("style attribute is blocked by style-src");
          if (name?.startsWith("on")) blocked.push("event handler attribute found");
        }
      },
    })
    .on("script:not([src])", {
      element() {
        bodies.push("");
      },
      text(chunk) {
        bodies[bodies.length - 1] += chunk.text;
      },
    })
    .transform(html);
  assert.equal(blocked.length, 0, `${file}: ${blocked[0]}`);
  const hashes = bodies.map(
    (body) => `'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`,
  );
  return [...new Set(hashes)].sort();
}

/**
 * Next reads header rules from the manifest, so an adapter that took them
 * from the build in memory would ship the rules without the page hashes.
 */
export function assertNoAdapter(
  env: Record<string, string | undefined>,
  configured: string | undefined,
): void {
  assert.ok(
    !env.NEXT_ADAPTER_PATH && !configured,
    "a Next build adapter is active; it takes the header rules before the page hashes are written",
  );
}

/**
 * Builds a rule the way `next build` does. Vercel routes on the regex and
 * `next start` on the source, so both must come from Next's own function.
 */
function built(source: Rule): BuiltRule {
  return buildCustomRoute("header", source) as BuiltRule;
}

function hasCsp(entry: Rule): boolean {
  return entry.headers.some((header) => header.key.toLowerCase() === CSP.toLowerCase());
}

function assertShape(manifest: RoutesManifest): void {
  assert.equal(manifest.version, 3, "unknown routes manifest version");
  assert.ok(Array.isArray(manifest.headers), "routes manifest has no headers");
  assert.equal(manifest.caseSensitive, true, "routes manifest is not case sensitive");
  for (const entry of manifest.headers) {
    const expected = built({ source: entry.source, headers: entry.headers }).regex;
    assert.equal(entry.regex, expected, `regex of ${entry.source} is not the one Next builds`);
  }
}

function pageRules(hashes: Hashes): BuiltRule[] {
  for (const route of ["/", NOT_FOUND]) {
    assert.ok(hashes[route], `${route} was not prerendered`);
  }
  const pages = Object.entries(hashes).filter(([route]) => route !== NOT_FOUND);
  const taken = [...pages.map(([route]) => route), ...API_ROUTES]
    .map((route) => route.slice(1))
    .filter((route) => route !== "");
  return [
    ...pages.map(([route, list]) => built(rule(route, policy(list)))),
    built(rule(`/:path((?!(?:${taken.join("|")})$).+)`, policy(hashes[NOT_FOUND] ?? []))),
  ];
}

/**
 * Replaces the placeholder rule of a finished build with one policy per
 * prerendered page and the not-found policy for every other path.
 */
export function writeCsp(manifest: RoutesManifest, hashes: Hashes): RoutesManifest {
  assertShape(manifest);
  const placeholders = manifest.headers.filter((entry) => entry.source === PAGES_SOURCE);
  assert.equal(placeholders.length, 1, "expected exactly one placeholder page rule");
  const [placeholder] = placeholders;
  assert.deepEqual(
    placeholder?.headers,
    rule(PAGES_SOURCE, policy([])).headers,
    "the placeholder has changed",
  );
  const others = [...manifest.headers, ...(manifest.onMatchHeaders ?? [])].filter(
    (entry) => entry !== placeholder && hasCsp(entry),
  );
  assert.deepEqual(
    others.map((entry) => entry.source),
    [...API_ROUTES],
    "unexpected Content-Security-Policy rule in the routes manifest",
  );
  return {
    ...manifest,
    headers: manifest.headers.flatMap((entry) =>
      entry === placeholder ? pageRules(hashes) : [entry],
    ),
  };
}

/**
 * Checks the manifest as written against the pages as built: one policy per
 * path, equal to what that page's scripts need, and no rule left over.
 */
export function verifyCsp(manifest: RoutesManifest, hashes: Hashes): void {
  assertShape(manifest);
  assert.ok(
    manifest.headers.every((entry) => entry.source !== PAGES_SOURCE),
    "the placeholder is still in the routes manifest",
  );
  const rules = manifest.headers.filter(hasCsp);
  const used = new Set<BuiltRule>();
  const policyOf = (path: string): string | undefined => {
    const matching = rules.filter((entry) => new RegExp(entry.regex).test(path));
    assert.equal(matching.length, 1, `${path} has ${matching.length} policies`);
    for (const entry of matching) used.add(entry);
    return matching[0]?.headers.find((header) => header.key === CSP)?.value;
  };
  for (const route of API_ROUTES) {
    assert.equal(policyOf(route), API_POLICY, `${route} does not have the API policy`);
  }
  for (const [route, list] of Object.entries(hashes)) {
    assert.equal(policyOf(route), policy(list), `policy of ${route} does not match its scripts`);
  }
  for (const path of UNKNOWN_PATHS) {
    const expected = policy(hashes[NOT_FOUND] ?? []);
    assert.equal(policyOf(path), expected, `${path} does not have the not-found policy`);
  }
  for (const entry of rules) {
    assert.ok(used.has(entry), `${entry.source} matches no page`);
  }
}

/**
 * Fails when a second build file carries the rules, since only one of them is rewritten.
 */
export function assertOnlyCopy(files: readonly (readonly [name: string, text: string])[]): void {
  for (const [name, text] of files) {
    assert.ok(!text.includes(PAGES_SOURCE), `${name} also carries the header rules`);
  }
}
