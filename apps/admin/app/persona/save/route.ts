import {
  approveFact,
  publishVersion,
  revokeFact,
  saveFact,
  saveVoice,
  setAiEnabled,
} from "../../../lib/persona.ts";
import { returnPath } from "../../../lib/request-guard.ts";
import { connectResolved } from "../../../lib/target.ts";
import { gate, refuse } from "../../projects/guard.ts";

export const dynamic = "force-dynamic";

/**
 * The one write route of the persona screen. The intent field picks voice, publish, fact,
 * approve, revoke or ai; an unknown intent gets a 400, and a stale form gets a 409 that echoes
 * nothing it could not already show. Every write needs the displayed target and runs as owner_admin.
 */
export async function POST(request: Request): Promise<Response> {
  const form = await request.formData();
  const gated = gate(form);
  if ("response" in gated) return gated.response;
  const connection = connectResolved(gated.resolved);
  const field = (name: string) => form.get(name);
  const intent = field("intent");
  let result: { ok: true } | { ok: false; reason: string; status?: 400 | 409 };
  if (intent === "voice") {
    result = await saveVoice(connection, {
      id: field("id"),
      voice: field("voice"),
      styleExamples: field("styleExamples"),
      boundaries: field("boundaries"),
      version: field("version"),
    });
  } else if (intent === "publish") {
    result = await publishVersion(connection, field("id"));
  } else if (intent === "fact") {
    result = await saveFact(connection, {
      id: field("id"),
      label: field("label"),
      body: field("body"),
      source: field("source"),
      effectiveFrom: field("effectiveFrom"),
      effectiveTo: field("effectiveTo"),
      expiresOn: field("expiresOn"),
      version: field("version"),
    });
  } else if (intent === "approve") {
    result = await approveFact(connection, {
      id: field("id"),
      allow: field("allow"),
      version: field("version"),
    });
  } else if (intent === "revoke") {
    result = await revokeFact(connection, field("id"));
  } else if (intent === "ai") {
    result = await setAiEnabled(connection, field("enabled"));
  } else {
    return refuse(400, "unknown persona action");
  }
  if (!result.ok && result.status !== undefined) return refuse(result.status, result.reason);
  const base = returnPath(request.headers.get("referer"), request.headers.get("host") ?? "");
  const path = base.split("?")[0] ?? "/persona";
  const notice = result.ok ? "Saved." : `Not saved: ${result.reason}`;
  return new Response(null, {
    status: 303,
    headers: { Location: `${path}?notice=${encodeURIComponent(notice)}` },
  });
}
