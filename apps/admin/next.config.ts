import type { NextConfig } from "next";
import { assertNotHosted } from "./lib/guard.ts";

assertNotHosted();

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ["@myblog/ui", "@myblog/db", "@myblog/content", "@myblog/persona"],
};

export default config;
