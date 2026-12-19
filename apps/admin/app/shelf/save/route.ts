import { returnPath } from "../../../lib/request-guard.ts";
import { saveMedia } from "../../../lib/shelf.ts";
import { connectResolved } from "../../../lib/target.ts";
import { gate } from "../../projects/guard.ts";

export const dynamic = "force-dynamic";

/** Adds or edits one media entry: its kind, text, link, dates, order and visibility. */
export async function POST(request: Request): Promise<Response> {
  const form = await request.formData();
  const gated = gate(form);
  if ("response" in gated) return gated.response;
  const connection = connectResolved(gated.resolved);
  const result = await saveMedia(connection, {
    id: form.get("id"),
    kind: form.get("kind"),
    title: form.get("title"),
    creator: form.get("creator"),
    url: form.get("url"),
    note: form.get("note"),
    startedOn: form.get("startedOn"),
    finishedOn: form.get("finishedOn"),
    position: form.get("position"),
    hidden: form.get("hidden"),
  });
  const base = returnPath(request.headers.get("referer"), request.headers.get("host") ?? "");
  const path = base.split("?")[0] ?? "/shelf";
  const notice = result.ok ? "Saved." : `Not saved: ${result.reason}`;
  return new Response(null, {
    status: 303,
    headers: { Location: `${path}?notice=${encodeURIComponent(notice)}` },
  });
}
