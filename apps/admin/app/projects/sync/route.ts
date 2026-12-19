import { afterPublicSave } from "../../../lib/deploy.ts";
import { syncRepositories } from "../../../lib/github-sync.ts";
import { returnPath } from "../../../lib/request-guard.ts";
import { afterProjectSave } from "../../../lib/search-prune.ts";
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

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost"]);

/**
 * The GitHub address the test stack may substitute. It is honoured only while
 * ADMIN_DEPLOY_ALLOW_LOOPBACK=1 and only for plain http on a loopback host; otherwise undefined.
 */
function testGithubBase(env: Record<string, string | undefined>): string | undefined {
  const raw = env.ADMIN_GITHUB_API_BASE;
  if (raw === undefined || raw === "" || env.ADMIN_DEPLOY_ALLOW_LOOPBACK !== "1") return undefined;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname)
      ? parsed.origin
      : undefined;
  } catch {
    return undefined;
  }
}

/** Pulls the owner's public repositories from GitHub into the displayed target's database,
 * then asks for one debounced deploy when the sync completed on prod. */
export async function POST(request: Request): Promise<Response> {
  const form = await request.formData();
  const gated = gate(form);
  if ("response" in gated) return gated.response;
  const login = form.get("login");
  if (typeof login !== "string" || login.trim() === "")
    return refuse(400, "a GitHub login is required");
  const connection = connectResolved(gated.resolved);
  const result = await syncRepositories(connection, {
    login: login.trim(),
    baseUrl: testGithubBase(process.env),
  });
  if (result.status === "failed") return back(request, `Sync failed: ${result.error}`);
  afterPublicSave(gated.resolved);
  await afterProjectSave(connection);
  return back(
    request,
    `Synced ${result.fetched} repositories: ${result.created} new, ${result.missing} no longer public, ${result.skipped} skipped.`,
  );
}
