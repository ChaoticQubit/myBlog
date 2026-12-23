import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import { generateKey, KEY_COOKIE } from "./lib/access-key.ts";

const localUrl =
  process.env.DATABASE_URL_OWNER_ADMIN || "postgres://owner_admin:x@127.0.0.1:54322/postgres";
const prodUrl = "postgres://owner_admin:x@prod.invalid:5432/postgres";

const dnsPreload = fileURLToPath(new URL("./e2e/localhost-dns.cjs", import.meta.url));
process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --require ${dnsPreload}`.trim();

process.env.PW_ADMIN_KEY ??= generateKey();
export const ADMIN_KEY = process.env.PW_ADMIN_KEY;
export const TARGET_FILE = join(tmpdir(), "myblog-admin-e2e-target");
export const EMPTY_ROOT = join(tmpdir(), "myblog-admin-e2e-root");
export const CONTENT_ROOT = join(tmpdir(), "myblog-admin-e2e-content");
export const HOOK_PORT = 4199;
export const GITHUB_PORT = 4197;
export const VERCEL_PORT = 4198;
export const PROD_DB_URL = process.env.E2E_PROD_ADMIN_URL || "";
export const LOCAL_DB_URL = localUrl;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  globalSetup: "./e2e/backup-service.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    {
      name: "webkit",
      use: { browserName: "webkit" },
      testMatch:
        "**/{about,cookie-scope,csp,data,editor,editor-blocks,editor-paste,editor-screen,essay,live,picture-picker,pictures,preview,projects-screen,settings,shelf,supabase,vercel}.e2e.ts",
    },
  ],
  use: {
    baseURL: "http://admin.localhost:4100",
    storageState: {
      cookies: [
        {
          name: KEY_COOKIE,
          value: ADMIN_KEY,
          domain: "admin.localhost",
          path: "/",
          expires: -1,
          httpOnly: true,
          secure: false,
          sameSite: "Strict" as const,
        },
      ],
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
      MYBLOG_ROOT: EMPTY_ROOT,
      ADMIN_CONTENT_ROOT: CONTENT_ROOT,
      DATABASE_URL_OWNER_ADMIN: localUrl,
      PROD_OWNER_ADMIN_URL: PROD_DB_URL || prodUrl,
      VERCEL_DEPLOY_HOOK_URL: `http://127.0.0.1:${HOOK_PORT}/hook`,
      ADMIN_DEPLOY_ALLOW_LOOPBACK: "1",
      ADMIN_GITHUB_API_BASE: `http://127.0.0.1:${GITHUB_PORT}`,
      ADMIN_VERCEL_API_BASE: `http://127.0.0.1:${VERCEL_PORT}`,
      ADMIN_DEPLOY_DEBOUNCE_MS: "400",
      GITHUB_LOGIN: "",
    },
  },
});
