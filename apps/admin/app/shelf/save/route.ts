import { returnPath } from "../../../lib/request-guard.ts";
import { saveMedia } from "../../../lib/shelf.ts";
import { connectResolved } from "../../../lib/target.ts";
import { gate, refuse } from "../../projects/guard.ts";

export const dynamic = "force-dynamic";

const EDIT_FIELDS = [
  "kind",
  "title",
  "creator",
  "url",
  "note",
  "startedOn",
  "finishedOn",
  "position",
];

function keptEdits(form: FormData): string {
  return EDIT_FIELDS.map((name) => {
    const value = form.get(name);
    return `${name}: ${typeof value === "string" ? value.replace(/\s+/g, " ") : ""}`;
  }).join("\n");
}

/**
 * Adds or edits one media entry: its kind, text, link, dates, order and visibility. A form with
 * an unrecognised value gets a 400, and a form older than the stored row gets a 409 that
 * echoes the submitted values so the edit can be applied again.
 */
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
    version: form.get("version"),
  });
  if (!result.ok && result.status === 409) {
    return refuse(409, `${result.reason}\n\nYour edits were not saved:\n${keptEdits(form)}\n`);
  }
  if (!result.ok && result.status !== undefined) return refuse(result.status, result.reason);
  const base = returnPath(request.headers.get("referer"), request.headers.get("host") ?? "");
  const path = base.split("?")[0] ?? "/shelf";
  const notice = result.ok ? "Saved." : `Not saved: ${result.reason}`;
  return new Response(null, {
    status: 303,
    headers: { Location: `${path}?notice=${encodeURIComponent(notice)}` },
  });
}
