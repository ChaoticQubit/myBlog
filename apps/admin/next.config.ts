import { activeTemplateId } from "@myblog/templates/registry";
import type { NextConfig } from "next";
import { assertNotHosted } from "./lib/guard.ts";

assertNotHosted();

/** The design the preview draws with: the one a build of the public site takes. */
const template = activeTemplateId(undefined, process.env);

/**
 * The proxy keeps only the first 10 MB of a request body unless it is told otherwise. An essay
 * save may be 32 MB and a picture 25 MB, so its limit sits just above the larger one.
 */
const config: NextConfig = {
  reactStrictMode: true,
  redirects: async () =>
    ["/profile", "/resume"].map((source) => ({ source, destination: "/about", permanent: false })),
  poweredByHeader: false,
  turbopack: { resolveAlias: { "@myblog/active-template": `@myblog/templates/${template}` } },
  env: { PREVIEW_TEMPLATE: template },
  experimental: { proxyClientMaxBodySize: "33mb" },
  transpilePackages: [
    "@myblog/ui",
    "@myblog/db",
    "@myblog/content",
    "@myblog/persona",
    "@myblog/site",
    "@myblog/blocks",
    "@myblog/templates",
  ],
};

export default config;
