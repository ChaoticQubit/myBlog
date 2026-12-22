import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadEssays } from "@myblog/content/load";
import { loadUnfinished } from "@myblog/content/unfinished";
import { activeTemplateId } from "@myblog/templates/registry";
import { THEME_BOOTSTRAP_CSP_SOURCE } from "@myblog/ui/lib/theme-bootstrap";
import type { NextConfig } from "next";

type Hashes = Record<string, string[]>;

const NOT_FOUND = "/_not-found";

/**
 * Reads the per-page inline script hashes written by scripts/csp-hashes.ts.
 * Absent on the first build pass, in which case no page hashes are allowed.
 */
function loadHashes(): Hashes {
  const file = join(process.cwd(), ".next", "cache", "csp-hashes.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Hashes) : {};
}

/**
 * The second build pass reuses the first pass build id, because the id is
 * embedded in each page's inline flight script and therefore in its hash.
 */
function pinnedBuildId(): string | null {
  const file = join(process.cwd(), ".next", "cache", "build-id");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : null;
}

function policy(hashes: readonly string[]): string {
  return [
    "default-src 'self'",
    `script-src 'self' ${THEME_BOOTSTRAP_CSP_SOURCE} ${hashes.join(" ")}`.trim(),
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
}

const API_ROUTES = ["/api/search", "/api/chat"] as const;
const SEARCH_POLICY = "default-src 'none'; frame-ancestors 'none'";

const SECURITY_HEADERS = [
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
];

/**
 * One CSP per prerendered page, plus one for every other path (the 404 page).
 * The paths are disjoint, so a response never carries two policies.
 */
function cspRules(hashes: Hashes) {
  const pages = Object.entries(hashes).filter(([route]) => route !== NOT_FOUND);
  const rules = pages.map(([route, list]) => ({
    source: route,
    headers: [{ key: "Content-Security-Policy", value: policy(list) }],
  }));
  for (const route of API_ROUTES) {
    rules.push({
      source: route,
      headers: [{ key: "Content-Security-Policy", value: SEARCH_POLICY }],
    });
  }
  const taken = [...pages.map(([route]) => route), ...API_ROUTES]
    .map((route) => route.slice(1))
    .filter((route) => route !== "");
  const exclude = taken.length > 0 ? `(?!(?:${taken.join("|")})$)` : "";
  rules.push({
    source: `/:path(${exclude}.+)`,
    headers: [{ key: "Content-Security-Policy", value: policy(hashes[NOT_FOUND] ?? []) }],
  });
  return rules;
}

const root = join(process.cwd(), "..", "..");
const content = loadEssays({ root, env: process.env });
const unfinished = loadUnfinished({ root, env: process.env });

const template = activeTemplateId(undefined, process.env);

const config: NextConfig = {
  env: {
    MYBLOG_WITHDRAWN: JSON.stringify(content.withdrawn),
    MYBLOG_SEARCHABLE: JSON.stringify({
      essays: content.published.map((essay) => essay.front.slug),
      unfinished: unfinished.published.map((entry) => entry.front.slug),
    }),
  },
  reactStrictMode: true,
  transpilePackages: ["@myblog/db", "@myblog/persona", "@myblog/search", "@myblog/templates"],
  turbopack: {
    resolveAlias: { "@myblog/active-template": `@myblog/templates/${template}` },
  },
  generateBuildId: pinnedBuildId,
  experimental: { caseSensitiveRoutes: true },
  async redirects() {
    return [...content.redirects].map(([old, live]) => ({
      source: `/writing/${old}`,
      destination: `/writing/${live}`,
      permanent: true,
    }));
  },
  async headers() {
    const csp = process.env.NODE_ENV === "production" ? cspRules(loadHashes()) : [];
    return [{ source: "/:path*", headers: SECURITY_HEADERS }, ...csp];
  },
};

export default config;
