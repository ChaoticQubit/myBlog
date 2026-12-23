import { existsSync } from "node:fs";
import { join } from "node:path";
import { activeTemplateId } from "@myblog/templates/registry";
import type { NextConfig } from "next";
import { CERTIFICATE } from "./lib/certificate.ts";
import { buildValues } from "./lib/site.ts";
import { indexSite } from "./lib/site-data.ts";
import { configCspRules } from "./scripts/csp-routes.ts";

const SECURITY_HEADERS = [
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
];

const stepHasRun = existsSync(join(process.cwd(), ".site", "site.json"));
const release = buildValues(stepHasRun ? indexSite() : undefined);
const template = activeTemplateId(release.templateId, process.env);

const config: NextConfig = {
  env: {
    MYBLOG_WITHDRAWN: JSON.stringify(release.withdrawn),
    MYBLOG_OFF: JSON.stringify(release.off),
  },
  reactStrictMode: true,
  transpilePackages: ["@myblog/db", "@myblog/persona", "@myblog/search", "@myblog/templates"],
  turbopack: {
    resolveAlias: { "@myblog/active-template": `@myblog/templates/${template}` },
  },
  experimental: { caseSensitiveRoutes: true },
  outputFileTracingIncludes: {
    "/api/search": [`./${CERTIFICATE}`],
    "/api/chat": [`./${CERTIFICATE}`],
  },
  async redirects() {
    return release.redirects;
  },
  async headers() {
    const csp = process.env.NODE_ENV === "production" ? configCspRules() : [];
    return [{ source: "/:path*", headers: SECURITY_HEADERS }, ...csp];
  },
};

export default config;
