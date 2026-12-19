import type { Resolved } from "../../lib/target.ts";
import { checkDisplayedTarget, currentTarget, resolveTarget } from "../../lib/target.ts";

export function refuse(status: number, message: string): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain" } });
}

/**
 * The shared gate of the projects write routes. The proxy has already checked Host and Origin;
 * this checks that the form carries the target its page displayed and that the target resolves.
 */
export function gate(form: FormData): { resolved: Resolved } | { response: Response } {
  const check = checkDisplayedTarget(form.get("displayedTarget"), currentTarget());
  if (check === "invalid") return { response: refuse(400, "missing displayed target") };
  if (check === "stale") {
    return { response: refuse(409, "the target changed since this page was shown") };
  }
  try {
    return { resolved: resolveTarget() };
  } catch {
    return { response: refuse(400, "the admin target cannot be resolved") };
  }
}
