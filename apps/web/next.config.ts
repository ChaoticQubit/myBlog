import { join } from "node:path";
import { loadEssays } from "@myblog/content/load";
import { loadUnfinished } from "@myblog/content/unfinished";
import { activeTemplateId } from "@myblog/templates/registry";
import type { NextConfig } from "next";
import { configCspRules } from "./scripts/csp-routes.ts";

const SECURITY_HEADERS = [
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
];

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
  experimental: { caseSensitiveRoutes: true },
  async redirects() {
    return [...content.redirects].map(([old, live]) => ({
      source: `/writing/${old}`,
      destination: `/writing/${live}`,
      permanent: true,
    }));
  },
  async headers() {
    const csp = process.env.NODE_ENV === "production" ? configCspRules() : [];
    return [{ source: "/:path*", headers: SECURITY_HEADERS }, ...csp];
  },
};

export default config;
