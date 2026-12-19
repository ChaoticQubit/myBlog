import { type NextRequest, NextResponse } from "next/server";
import {
  judgeAccess,
  KEY_COOKIE,
  KEY_COOKIE_ATTRIBUTES,
  KEY_ENV,
  KEY_PARAM,
} from "./lib/access-key.ts";
import { judgeRequest, SECURITY_HEADERS } from "./lib/request-guard.ts";

function forbidden(): NextResponse {
  return new NextResponse("Forbidden", { status: 403 });
}

/**
 * Gate for every request: loopback Host, same-origin Origin on writes, the start-time
 * access key as a cookie, and fixed security headers on every response.
 * A GET with the right key in the query is swapped for the cookie and a redirect that drops it.
 * No CORS headers are ever added.
 */
export function proxy(request: NextRequest): NextResponse {
  const verdict = judgeRequest(
    request.method,
    request.headers.get("host"),
    request.headers.get("origin"),
  );
  let response = forbidden();
  if (verdict.allowed) {
    const key = process.env[KEY_ENV] ?? "";
    const queryKey = request.nextUrl.searchParams.get(KEY_PARAM);
    const access = judgeAccess(request.method, request.headers.get("cookie"), queryKey, key);
    if (access === "cookie") {
      response = NextResponse.next();
    } else if (access === "exchange") {
      const rest = new URLSearchParams(request.nextUrl.searchParams);
      rest.delete(KEY_PARAM);
      const path = request.nextUrl.pathname.startsWith("//") ? "/" : request.nextUrl.pathname;
      const query = rest.size > 0 ? `?${rest}` : "";
      const origin = `http://${request.headers.get("host")}`;
      response = NextResponse.redirect(new URL(`${path}${query}`, origin), 303);
      response.headers.append("Set-Cookie", `${KEY_COOKIE}=${key}; ${KEY_COOKIE_ATTRIBUTES}`);
    }
  }
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(name, value);
  return response;
}
