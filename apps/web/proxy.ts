import { createHash } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { canonicalPath } from "./lib/canonical-path";

const WITHDRAWN = new Set<string>(JSON.parse(process.env.MYBLOG_WITHDRAWN ?? "[]") as string[]);
const WRITING_SLUG = /^\/writing\/([^/]+)$/;
const GONE_STYLE =
  "body{margin:0;display:grid;min-height:100vh;place-items:center;font:1.125rem/1.5 Georgia,serif;color:#222;background:#fff}@media(prefers-color-scheme:dark){body{color:#ddd;background:#111}}main{max-width:32rem;padding:1.5rem}a{color:inherit}";
const GONE_POLICY = [
  "default-src 'none'",
  `style-src 'sha256-${createHash("sha256").update(GONE_STYLE).digest("base64")}'`,
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join("; ");
const GONE_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Withdrawn</title><style>${GONE_STYLE}</style></head><body><main><h1>This essay was withdrawn.</h1><p><a href="/writing">Read the other writing</a></p></main></body></html>`;

/**
 * The 410 answer for a withdrawn essay: a self-contained page with its own
 * policy, since it is not one of the prerendered pages the build hashes.
 */
function gone(): NextResponse {
  return new NextResponse(GONE_PAGE, {
    status: 410,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": GONE_POLICY,
      "X-Robots-Tag": "noindex",
    },
  });
}

/**
 * Sends a request whose path is not spelled canonically to the canonical
 * path with a 308, and answers 410 for a withdrawn essay. The per-page CSP headers are matched on the raw path and
 * the router decodes it, so only one spelling per page may reach them.
 */
export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  const canonical = canonicalPath(pathname);
  if (canonical === pathname) {
    const slug = WRITING_SLUG.exec(pathname)?.[1];
    return slug !== undefined && WITHDRAWN.has(slug) ? gone() : NextResponse.next();
  }
  const target = new URL(canonical, request.nextUrl.origin);
  target.search = request.nextUrl.search;
  return NextResponse.redirect(target, 308);
}

export const config = { matcher: ["/((?!_next/|api/).*)"] };
