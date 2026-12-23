import { type NextRequest, NextResponse } from "next/server";
import {
  judgeAccess,
  KEY_COOKIE,
  KEY_COOKIE_ATTRIBUTES,
  KEY_ENV,
  KEY_PARAM,
} from "./lib/access-key.ts";
import {
  createNonce,
  isPreviewPath,
  judgeRequest,
  previewHeaders,
  previewRequestAllowed,
  securityHeaders,
} from "./lib/request-guard.ts";

function forbidden(): NextResponse {
  return new NextResponse("Forbidden", { status: 403 });
}

/** Next reads the nonce for its own scripts from the policy on the request. */
function passOn(request: NextRequest, policy: string): NextResponse {
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  return NextResponse.next({ request: { headers } });
}

/**
 * Gate for every request: loopback Host, same-origin Origin on writes, the start-time
 * access key as a cookie, and the security headers on every response.
 * A GET with the right key in the query is swapped for the cookie and a redirect that drops it.
 * No CORS headers are ever added.
 */
export function proxy(request: NextRequest): NextResponse {
  const verdict = judgeRequest(
    request.method,
    request.headers.get("host"),
    request.headers.get("origin"),
  );
  const preview = isPreviewPath(request.nextUrl.pathname);
  const framed =
    !preview ||
    previewRequestAllowed(
      request.method,
      request.headers.get("sec-fetch-dest"),
      request.headers.get("sec-fetch-site"),
    );
  const policed = preview ? previewHeaders : securityHeaders;
  const headers = policed(createNonce(), process.env.NODE_ENV === "development");
  let response = forbidden();
  if (verdict.allowed && framed) {
    const key = process.env[KEY_ENV] ?? "";
    const queryKey = request.nextUrl.searchParams.get(KEY_PARAM);
    const access = judgeAccess(request.method, request.headers.get("cookie"), queryKey, key);
    if (access === "cookie") {
      response = passOn(request, headers["Content-Security-Policy"] ?? "");
    } else if (access === "exchange" && !preview) {
      const rest = new URLSearchParams(request.nextUrl.searchParams);
      rest.delete(KEY_PARAM);
      const path = request.nextUrl.pathname.startsWith("//") ? "/" : request.nextUrl.pathname;
      const query = rest.size > 0 ? `?${rest}` : "";
      const origin = `http://${request.headers.get("host")}`;
      response = NextResponse.redirect(new URL(`${path}${query}`, origin), 303);
      response.headers.append("Set-Cookie", `${KEY_COOKIE}=${key}; ${KEY_COOKIE_ATTRIBUTES}`);
    }
  }
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}
