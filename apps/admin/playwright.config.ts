import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const ownerAdminUrl =
  process.env.DATABASE_URL_OWNER_ADMIN || "postgres://owner_admin:x@127.0.0.1:54322/postgres";

export const TARGET_FILE = join(tmpdir(), "myblog-admin-e2e-target");

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: "http://127.0.0.1:4100" },
  webServer: {
    command: "bun --bun next dev -p 4100 -H 127.0.0.1",
    url: "http://127.0.0.1:4100",
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ADMIN_TARGET_FILE: TARGET_FILE,
      DATABASE_URL_OWNER_ADMIN: ownerAdminUrl,
      PROD_OWNER_ADMIN_URL: ownerAdminUrl,
    },
  },
});
