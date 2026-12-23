import { defineConfig } from "@playwright/test";

const EMPTY = process.env.E2E_PROFILE === "empty";
const PORT = EMPTY ? 3101 : 3100;
const RELEASED_PORT = 3102;
const SWITCHED_OFF_PORT = 3103;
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
 * The reader URL of the stack, pointed at a database the e2e seeds, or blank outside the dev
 * container so the seeding step fails loudly instead of the server guessing.
 */
function readerUrl(database: string): string {
  const raw = process.env.DATABASE_URL_WEB_READER ?? "";
  if (raw === "") return "";
  const url = new URL(raw);
  url.pathname = `/${database}`;
  return url.toString();
}

const released = (database: string) => ({
  DATABASE_URL_WEB_READER: readerUrl(database),
  EMBED_URL: "",
  EMBED_SECRET: "",
  MYBLOG_E2E_FAKE_CHAT: "1",
});

/**
 * Runs every spec against the production build in Chromium and WebKit at
 * 390 and 1440 px. The build is the package build script, because the CSP
 * hashes are only written after the build. `MYBLOG_SITE=fixtures` builds the pages from a release
 * made of `fixtures/`. `E2E_PROFILE=empty` is the second invocation: it builds with nothing released
 * and runs only the profile and discovery specs. `DATABASE_URL_WEB_READER` is blanked in both, so
 * no page server depends on a database.
 * `search.spec.ts` and `persona.spec.ts` run against a second server, started from the same build,
 * whose database `scripts/search-e2e-db.ts` fills with a release of the same fixtures. It binds
 * 0.0.0.0 like the compose `web` service, so `request.url` carries that address and the chat origin
 * check has to use the Host header. It sets `MYBLOG_E2E_FAKE_CHAT=1`, so the model and the budget
 * are fakes while retrieval and the switches are real, and it has no embed function, so search
 * answers in keyword mode. A third server reads a release with search and chat switched off.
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
  projects: [
    ...matrix.map(({ browserName, viewport }) => ({
      name: `${browserName}-${viewport.width}`,
      testIgnore: /(search|persona)\.spec\.ts/,
      use: { browserName, viewport },
    })),
    ...(EMPTY
      ? []
      : matrix.map(({ browserName, viewport }) => ({
          name: `released-${browserName}-${viewport.width}`,
          testMatch: /(search|persona)\.spec\.ts/,
          use: { browserName, viewport, baseURL: `http://localhost:${RELEASED_PORT}` },
        }))),
  ],
  webServer: [
    {
      command: `bun run build && bun --bun next start -p ${PORT} -H 0.0.0.0`,
      url: `http://localhost:${PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: BUILD_TIMEOUT_MS,
      env: {
        DATABASE_URL_WEB_READER: "",
        ...(EMPTY ? { MYBLOG_SITE: "empty" } : { MYBLOG_SITE: "fixtures" }),
      },
    },
    ...(EMPTY
      ? []
      : [
          {
            command: `bun ../../scripts/search-e2e-db.ts && bun --bun next start -p ${RELEASED_PORT} -H 0.0.0.0`,
            url: `http://localhost:${RELEASED_PORT}`,
            reuseExistingServer: !process.env.CI,
            timeout: BUILD_TIMEOUT_MS,
            env: released("search_e2e"),
          },
          {
            command: `bun --bun next start -p ${SWITCHED_OFF_PORT} -H 0.0.0.0`,
            url: `http://localhost:${SWITCHED_OFF_PORT}`,
            reuseExistingServer: !process.env.CI,
            timeout: BUILD_TIMEOUT_MS,
            env: released("search_e2e_off"),
          },
        ]),
  ],
});
