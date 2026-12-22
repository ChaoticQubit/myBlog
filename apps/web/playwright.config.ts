import { defineConfig } from "@playwright/test";

const EMPTY = process.env.E2E_PROFILE === "empty";
const PORT = EMPTY ? 3101 : 3100;
const SEARCH_PORT = 3102;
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
 * The reader URL of the stack, pointed at the database the search e2e seeds, or blank outside
 * the dev container so the seeding step fails loudly instead of the server guessing.
 */
function searchReaderUrl(): string {
  const raw = process.env.DATABASE_URL_WEB_READER ?? "";
  if (raw === "") return "";
  const url = new URL(raw);
  url.pathname = "/search_e2e";
  return url.toString();
}

/**
 * Runs every spec against the production build in Chromium and WebKit at
 * 390 and 1440 px. The build is the package build script, because the CSP
 * hashes are only written after the build. `MYBLOG_SITE=fixtures` builds from a release
 * made of `fixtures/`, and `MYBLOG_CONTENT=fixtures` does the same for the pages that still
 * read files. `E2E_PROFILE=empty` is the second invocation: it builds with nothing released,
 * drops `MYBLOG_CONTENT`, and runs only the profile and discovery specs. `DATABASE_URL_WEB_READER`
 * is blanked in both so contact links never depend on a database.
 * The default server binds 0.0.0.0 like the compose `web` service, so `request.url` carries that address
 * and the chat origin check has to use the Host header. It also sets `MYBLOG_E2E_FAKE_CHAT=1`, so `/api/chat` answers from in-memory
 * samples for `persona.spec.ts`. `search.spec.ts` is the exception: it runs against a second server on its own port, started
 * from the same build, whose database is seeded by `scripts/search-e2e-db.ts` with the fixture
 * index. That server has no embed function, so it answers in keyword mode.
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
      testIgnore: /search\.spec\.ts/,
      use: { browserName, viewport },
    })),
    ...(EMPTY
      ? []
      : matrix.map(({ browserName, viewport }) => ({
          name: `search-${browserName}-${viewport.width}`,
          testMatch: /search\.spec\.ts/,
          use: { browserName, viewport, baseURL: `http://localhost:${SEARCH_PORT}` },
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
        ...(EMPTY
          ? { MYBLOG_SITE: "empty", MYBLOG_CONTENT: "" }
          : { MYBLOG_SITE: "fixtures", MYBLOG_CONTENT: "fixtures", MYBLOG_E2E_FAKE_CHAT: "1" }),
      },
    },
    ...(EMPTY
      ? []
      : [
          {
            command: `bun ../../scripts/search-e2e-db.ts && bun --bun next start -p ${SEARCH_PORT}`,
            url: `http://localhost:${SEARCH_PORT}`,
            reuseExistingServer: !process.env.CI,
            timeout: BUILD_TIMEOUT_MS,
            env: {
              DATABASE_URL_WEB_READER: searchReaderUrl(),
              EMBED_URL: "",
              EMBED_SECRET: "",
              MYBLOG_CONTENT: "fixtures",
            },
          },
        ]),
  ],
});
