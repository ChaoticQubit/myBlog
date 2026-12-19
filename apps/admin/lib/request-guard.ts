import { ADMIN_PORT } from "./guard.ts";

export const ALLOWED_HOSTS: readonly string[] = [
  `127.0.0.1:${ADMIN_PORT}`,
  `localhost:${ADMIN_PORT}`,
];

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

export type Verdict = { allowed: true } | { allowed: false; reason: string };

/**
 * Decides whether a request may reach the admin.
 * The Host must be exactly a loopback name with the admin port. Every method other
 * than GET and HEAD must also carry an Origin equal to http:// plus that Host.
 */
export function judgeRequest(method: string, host: string | null, origin: string | null): Verdict {
  if (host === null || !ALLOWED_HOSTS.includes(host)) {
    return { allowed: false, reason: "host not allowed" };
  }
  const verb = method.toUpperCase();
  if (verb === "GET" || verb === "HEAD") return { allowed: true };
  if (origin !== `http://${host}`) return { allowed: false, reason: "origin not allowed" };
  return { allowed: true };
}
