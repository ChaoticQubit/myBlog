import { defineConfig } from "@playwright/test";

const EMPTY = process.env.E2E_PROFILE === "empty";
const PORT = EMPTY ? 3101 : 3100;
const NARROW = { width: 390, height: 844 };
const WIDE = { width: 1440, height: 900 };
const BUILD_TIMEOUT_MS = 600_000;

const matrix = [
  { browserName: "chromium", viewport: NARROW },
  { browserName: "chromium", viewport: WIDE },
  { browserName: "webkit", viewport: NARROW },
  { browserName: "webkit", viewport: WIDE },
] as const;

/**
 * Runs every spec against the production build in Chromium and WebKit at
 * 390 and 1440 px. The build is the package build script, because the CSP
 * hashes only exist after its two passes. `MYBLOG_CONTENT=fixtures` pins the
 * content to `fixtures/essays`, so real essays never change what e2e asserts.
 * `E2E_PROFILE=empty` is the second invocation: it drops `MYBLOG_CONTENT`, so
 * there is no profile, and runs only the profile and discovery specs. `DATABASE_URL_WEB_READER`
 * is blanked in both so contact links never depend on a database.
 */
export default defineConfig({
  testDir: "./e2e",
  ...(EMPTY ? { testMatch: /(profile|discovery)\.spec\.ts/ } : {}),
  outputDir: "./test-results/artifacts",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: matrix.map(({ browserName, viewport }) => ({
    name: `${browserName}-${viewport.width}`,
    use: { browserName, viewport },
  })),
  webServer: {
    command: `bun run build && bun --bun next start -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: BUILD_TIMEOUT_MS,
    env: {
      DATABASE_URL_WEB_READER: "",
      ...(EMPTY ? { MYBLOG_CONTENT: "" } : { MYBLOG_CONTENT: "fixtures" }),
    },
  },
});
