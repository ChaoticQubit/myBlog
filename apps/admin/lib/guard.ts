import assert from "node:assert/strict";

export const ADMIN_PORT = 4100;
export const ADMIN_HOST = "admin.localhost";

/**
 * Refuses to run on Vercel.
 * The admin is local only and must never be built or served by a hosted platform.
 */
export function assertNotHosted(env: Record<string, string | undefined> = process.env): void {
  assert(!env.VERCEL, "apps/admin is local only and must not run on Vercel");
}
