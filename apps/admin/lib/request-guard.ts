import { ADMIN_HOST, ADMIN_PORT } from "./guard.ts";

export const ALLOWED_HOSTS: readonly string[] = [`${ADMIN_HOST}:${ADMIN_PORT}`];

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "frame-ancestors 'none'",
  "Referrer-Policy": "same-origin",
  "Cache-Control": "no-store",
};

export type Verdict = { allowed: true } | { allowed: false; reason: string };

/**
 * Decides whether a request may reach the admin.
 * The Host must be exactly admin.localhost with the admin port, so the key cookie stays on one
 * name. Every method other than GET and HEAD must also carry an Origin equal to http:// plus Host.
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

/**
 * The path to send the owner back to after a form POST.
 * Only a same-origin Referer counts, and a path starting with two slashes is never returned.
 */
export function returnPath(referer: string | null, host: string): string {
  if (referer === null) return "/";
  let url: URL;
  try {
    url = new URL(referer);
  } catch {
    return "/";
  }
  if (url.host !== host || url.pathname.startsWith("//")) return "/";
  return `${url.pathname}${url.search}`;
}

/** RFC 9112 requires a 400 for a request that carries more than one Host header. */
export function hasDuplicateHost(rawHeaders: readonly string[]): boolean {
  let count = 0;
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i]?.toLowerCase() === "host") count += 1;
  }
  return count > 1;
}
