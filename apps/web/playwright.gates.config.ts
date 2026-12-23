import { defineConfig } from "@playwright/test";

/**
 * The feature gate: builds and serves the site once per switched off feature, so it runs apart
 * from the browser suite and never beside it, since both write `.next` and `.site`.
 */
export default defineConfig({
  testDir: "./gates",
  testMatch: /\.gate\.ts/,
  outputDir: "./test-results/gates",
  workers: 1,
  retries: 0,
  timeout: 300_000,
  reporter: [["list"]],
});
