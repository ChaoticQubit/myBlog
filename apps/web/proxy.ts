import { type NextRequest, NextResponse } from "next/server";
import { canonicalPath } from "./lib/canonical-path";

/**
 * Sends a request whose path is not spelled canonically to the canonical
 * path with a 308. The per-page CSP headers are matched on the raw path and
 * the router decodes it, so only one spelling per page may reach them.
 */
export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  const canonical = canonicalPath(pathname);
  if (canonical === pathname) return NextResponse.next();
  const target = new URL(canonical, request.nextUrl.origin);
  target.search = request.nextUrl.search;
  return NextResponse.redirect(target, 308);
}

export const config = { matcher: ["/((?!_next/|api/).*)"] };
