import type { Resolved } from "../../lib/target.ts";
import { checkDisplayedTarget, resolveTarget } from "../../lib/target.ts";

export function refuse(status: number, message: string): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain" } });
}

/**
 * The shared gate of the admin form write routes. The proxy has already checked Host and Origin;
 * this resolves the target once, checks that the form carries the target its page displayed
 * against that same value, and refuses a target that cannot be resolved.
 */
export function gate(
  form: FormData,
  resolve: () => Resolved = resolveTarget,
): { resolved: Resolved } | { response: Response } {
  let resolved: Resolved | null = null;
  try {
    resolved = resolve();
  } catch {
    resolved = null;
  }
  const check = checkDisplayedTarget(form.get("displayedTarget"), resolved?.target ?? "invalid");
  if (check === "invalid") return { response: refuse(400, "missing displayed target") };
  if (check === "stale") {
    return { response: refuse(409, "the target changed since this page was shown") };
  }
  if (resolved === null) return { response: refuse(400, "the admin target cannot be resolved") };
  return { resolved };
}
