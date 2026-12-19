import { returnPath } from "../../lib/request-guard.ts";
import {
  checkDisplayedTarget,
  currentTarget,
  isTarget,
  targetFilePath,
  writeTarget,
} from "../../lib/target.ts";

export const dynamic = "force-dynamic";

function refuse(status: number, message: string): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain" } });
}

/**
 * Rewrites .admin-target from a plain form POST. The proxy has already checked Host and Origin.
 * The form must carry the target its page displayed; a different current target gets 409.
 */
export async function POST(request: Request): Promise<Response> {
  const form = await request.formData();
  const target = form.get("target");
  if (!isTarget(target)) return refuse(400, "unknown admin target");
  const file = targetFilePath();
  const current = currentTarget();
  const check = checkDisplayedTarget(form.get("displayedTarget"), current);
  if (check === "invalid") return refuse(400, "missing displayed target");
  if (check === "stale") return refuse(409, "the target changed since this page was shown");
  if (current === "invalid" && target !== "local") {
    return refuse(400, "an invalid target can only be reset to local");
  }
  writeTarget(file, target);
  const location = returnPath(request.headers.get("referer"), request.headers.get("host") ?? "");
  return new Response(null, { status: 303, headers: { Location: location } });
}
