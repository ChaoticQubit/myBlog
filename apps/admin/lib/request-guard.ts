import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { ADMIN_HOST, ADMIN_PORT } from "./guard.ts";

export const ALLOWED_HOSTS: readonly string[] = [`${ADMIN_HOST}:${ADMIN_PORT}`];

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
  "Cache-Control": "no-store",
};

const NONCE = /^[A-Za-z0-9+/]{22}==$/;

/** Everything under it draws the site and not the dashboard. */
export const PREVIEW_ROOT = "/preview/";

export const isPreviewPath = (path: string): boolean => path.startsWith(PREVIEW_ROOT);

/** A fresh script nonce: 16 random bytes in base64. */
export function createNonce(): string {
  return randomBytes(16).toString("base64");
}

/**
 * The one policy of the dashboard. It takes nothing from the request. Style attributes are
 * allowed for pasted text in the editor; development also needs eval for React and
 * injected style elements for reloading.
 */
export function contentSecurityPolicy(nonce: string, development: boolean): string {
  assert(NONCE.test(nonce), "a nonce is 16 bytes in base64");
  return [
    "default-src 'none'",
    `frame-src http://${ALLOWED_HOSTS[0]}${PREVIEW_ROOT}`,
    `script-src 'self' 'nonce-${nonce}'${development ? " 'unsafe-eval'" : ""}`,
    `style-src 'self'${development ? " 'unsafe-inline'" : ""}`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/**
 * The policy of the site preview. Only the dashboard may frame it, and its page can send no
 * request and submit no form. Development also needs eval, injected styles and a reload socket.
 */
export function previewPolicy(nonce: string, development: boolean): string {
  assert(NONCE.test(nonce), "a nonce is 16 bytes in base64");
  return [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}'${development ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' ${development ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self'",
    "font-src 'self'",
    `connect-src ${development ? "'self'" : "'none'"}`,
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'self'",
  ].join("; ");
}

export function previewHeaders(nonce: string, development: boolean): Record<string, string> {
  return {
    ...SECURITY_HEADERS,
    "X-Frame-Options": "SAMEORIGIN",
    "Content-Security-Policy": previewPolicy(nonce, development),
  };
}

/**
 * Whether a preview address may answer: only a read, and, from a browser that says so, only as
 * the document of a frame on the dashboard's own origin.
 */
export function previewRequestAllowed(
  method: string,
  destination: string | null,
  site: string | null,
): boolean {
  const verb = method.toUpperCase();
  if (verb !== "GET" && verb !== "HEAD") return false;
  if (destination !== null && destination !== "iframe") return false;
  return site === null || site === "same-origin";
}

/** Every header a response of the dashboard carries, the refused ones too. */
export function securityHeaders(nonce: string, development: boolean): Record<string, string> {
  return {
    ...SECURITY_HEADERS,
    "Content-Security-Policy": contentSecurityPolicy(nonce, development),
  };
}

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
