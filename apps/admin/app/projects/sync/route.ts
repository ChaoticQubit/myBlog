import { syncRepositories } from "../../../lib/github-sync.ts";
import { returnPath } from "../../../lib/request-guard.ts";
import { connectResolved } from "../../../lib/target.ts";
import { gate, refuse } from "../guard.ts";

export const dynamic = "force-dynamic";

function back(request: Request, notice: string): Response {
  const base = returnPath(request.headers.get("referer"), request.headers.get("host") ?? "");
  const path = base.split("?")[0] ?? "/projects";
  return new Response(null, {
    status: 303,
    headers: { Location: `${path}?notice=${encodeURIComponent(notice)}` },
  });
}

/** Pulls the owner's public repositories from GitHub into the displayed target's database. */
export async function POST(request: Request): Promise<Response> {
  const form = await request.formData();
  const gated = gate(form);
  if ("response" in gated) return gated.response;
  const login = form.get("login");
  if (typeof login !== "string" || login.trim() === "")
    return refuse(400, "a GitHub login is required");
  const connection = connectResolved(gated.resolved);
  const result = await syncRepositories(connection, { login: login.trim() });
  if (result.status === "failed") return back(request, `Sync failed: ${result.error}`);
  return back(
    request,
    `Synced ${result.fetched} repositories: ${result.created} new, ${result.missing} no longer public, ${result.skipped} skipped.`,
  );
}
