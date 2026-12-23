import type { NextConfig } from "next";
import { assertNotHosted } from "./lib/guard.ts";

assertNotHosted();

/**
 * The proxy keeps only the first 10 MB of a request body unless it is told otherwise,
 * and a picture may be 25 MB, so its limit sits just above that.
 */
const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: { proxyClientMaxBodySize: "26mb" },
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
