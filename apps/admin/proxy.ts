import { type NextRequest, NextResponse } from "next/server";
import { judgeRequest, SECURITY_HEADERS } from "./lib/request-guard.ts";

/**
 * Gate for every request: loopback Host, same-origin Origin on writes, and fixed
 * security headers on every response. No CORS headers are ever added.
 */
export function proxy(request: NextRequest): NextResponse {
  const verdict = judgeRequest(
    request.method,
    request.headers.get("host"),
    request.headers.get("origin"),
  );
  const response = verdict.allowed
    ? NextResponse.next()
    : new NextResponse("Forbidden", { status: 403 });
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(name, value);
  return response;
}
