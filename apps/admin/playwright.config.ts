import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";
import { generateKey, KEY_COOKIE } from "./lib/access-key.ts";

const localUrl =
  process.env.DATABASE_URL_OWNER_ADMIN || "postgres://owner_admin:x@127.0.0.1:54322/postgres";
const prodUrl = "postgres://owner_admin:x@prod.invalid:5432/postgres";

process.env.PW_ADMIN_KEY ??= generateKey();
export const ADMIN_KEY = process.env.PW_ADMIN_KEY;
export const TARGET_FILE = join(tmpdir(), "myblog-admin-e2e-target");
export const WRITING_ROOT = join(tmpdir(), "myblog-admin-e2e-root");
export const PIN_PORT = 4198;
export const CONTENT_ROOT = join(tmpdir(), "myblog-admin-e2e-content");

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:4100",
    storageState: {
      cookies: ["127.0.0.1", "localhost"].map((domain) => ({
        name: KEY_COOKIE,
        value: ADMIN_KEY,
        domain,
        path: "/",
        expires: -1,
        httpOnly: true,
        secure: false,
        sameSite: "Strict" as const,
      })),
      origins: [],
    },
  },
  webServer: {
    command: "bun --bun next build && bun --bun next start -p 4100 -H 0.0.0.0",
    url: "http://127.0.0.1:4100",
    reuseExistingServer: false,
    timeout: 240_000,
    env: {
      ADMIN_KEY,
      ADMIN_TARGET_FILE: TARGET_FILE,
      MYBLOG_ROOT: WRITING_ROOT,
      PIN_API_BASE_URL: `http://127.0.0.1:${PIN_PORT}`,
      ADMIN_CONTENT_ROOT: CONTENT_ROOT,
      DATABASE_URL_OWNER_ADMIN: localUrl,
      PROD_OWNER_ADMIN_URL: prodUrl,
    },
  },
});
