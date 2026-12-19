import { afterPublicSave } from "../../../lib/deploy.ts";
import { redirectWithNotice, savedKey } from "../../../lib/notice.ts";
import { curateProject } from "../../../lib/projects.ts";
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
  if (!result.ok) return redirectWithNotice(request, "/projects", "failed", result.reason);
  const deploy = afterPublicSave(gated.resolved);
  await afterProjectSave(connection);
  return redirectWithNotice(
    request,
    "/projects",
    savedKey("database", gated.resolved.target, deploy),
  );
}
