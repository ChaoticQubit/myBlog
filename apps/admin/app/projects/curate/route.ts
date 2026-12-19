import { afterPublicSave } from "../../../lib/deploy.ts";
import { curateProject } from "../../../lib/projects.ts";
import { returnPath } from "../../../lib/request-guard.ts";
import { afterProjectSave } from "../../../lib/search-prune.ts";
import { connectResolved } from "../../../lib/target.ts";
import { gate } from "../guard.ts";

export const dynamic = "force-dynamic";

/** Saves one project's slug, order, visibility, featured flag and overrides. */
export async function POST(request: Request): Promise<Response> {
  const form = await request.formData();
  const gated = gate(form);
  if ("response" in gated) return gated.response;
  const connection = connectResolved(gated.resolved);
  const result = await curateProject(connection, {
    id: form.get("id"),
    slug: form.get("slug"),
    position: form.get("position"),
    hidden: form.get("hidden"),
    featured: form.get("featured"),
    titleOverride: form.get("titleOverride"),
    summaryOverride: form.get("summaryOverride"),
  });
  if (result.ok) {
    afterPublicSave(gated.resolved);
    await afterProjectSave(connection);
  }
  const base = returnPath(request.headers.get("referer"), request.headers.get("host") ?? "");
  const path = base.split("?")[0] ?? "/projects";
  const notice = result.ok ? "Saved." : `Not saved: ${result.reason}`;
  return new Response(null, {
    status: 303,
    headers: { Location: `${path}?notice=${encodeURIComponent(notice)}` },
  });
}
