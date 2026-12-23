import type { NextConfig } from "next";
import { assertNotHosted } from "./lib/guard.ts";

assertNotHosted();

/**
 * The proxy keeps only the first 10 MB of a request body unless it is told otherwise. An essay
 * save may be 32 MB and a picture 25 MB, so its limit sits just above the larger one.
 */
const config: NextConfig = {
  reactStrictMode: true,
  redirects: async () =>
    ["/profile", "/resume"].map((source) => ({ source, destination: "/about", permanent: false })),
  poweredByHeader: false,
  experimental: { proxyClientMaxBodySize: "33mb" },
  transpilePackages: [
    "@myblog/ui",
    "@myblog/db",
    "@myblog/content",
    "@myblog/persona",
    "@myblog/site",
    "@myblog/blocks",
  ],
};

export default config;
