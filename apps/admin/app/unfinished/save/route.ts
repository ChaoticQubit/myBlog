import { redirectWithNotice, savedKey } from "../../../lib/notice.ts";
import { judgeRequest } from "../../../lib/request-guard.ts";
import { checkDisplayedTarget, currentTarget } from "../../../lib/target.ts";
import {
  ConflictError,
  contentRoot,
  createEntry,
  ExistsError,
  StoreError,
  saveEntry,
  setPublished,
  UnsavedEditsError,
} from "../../../lib/unfinished-store.ts";

export const dynamic = "force-dynamic";

const ACTION_DETAIL: Record<string, string> = {
  create: "The new entry starts hidden; Publish it to put it on the Unfinished page.",
  publish: "The entry is now published.",
  withdraw: "The entry is now hidden from the public site.",
};

function refuse(status: number, message: string): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain" } });
}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

/**
 * Creates (hidden), saves, publishes or withdraws one entry in content/unfinished from a plain form POST.
 * The request guard runs here as well as in the proxy. The form must carry the target its
 * page displayed (stale gets 409) and the version of the entry it showed (changed gets 409).
 * Publish and withdraw also refuse with 409 when the submitted text differs from the file.
 */
export async function POST(request: Request): Promise<Response> {
  const host = request.headers.get("host");
  const verdict = judgeRequest(request.method, host, request.headers.get("origin"));
  if (!verdict.allowed) return refuse(403, verdict.reason);
  const form = await request.formData();
  const check = checkDisplayedTarget(form.get("displayedTarget"), currentTarget());
  if (check === "invalid") return refuse(400, "missing displayed target");
  if (check === "stale") return refuse(409, "the target changed since this page was shown");
  const slug = field(form, "slug");
  const version = field(form, "version");
  const action = field(form, "action");
  try {
    if (action === "create") {
      createEntry(contentRoot(), {
        title: field(form, "title"),
        question: field(form, "question"),
        status: field(form, "status"),
        body: field(form, "text"),
      });
    } else if (action === "save") saveEntry(contentRoot(), slug, field(form, "text"), version);
    else if (action === "publish" || action === "withdraw") {
      setPublished(contentRoot(), slug, action === "publish", version, field(form, "text"));
    } else return refuse(400, "unknown action");
  } catch (error) {
    if (
      error instanceof ConflictError ||
      error instanceof ExistsError ||
      error instanceof UnsavedEditsError
    )
      return refuse(409, error.message);
    if (error instanceof StoreError) return refuse(422, error.message);
    throw error;
  }
  const saved = savedKey("file", currentTarget() === "prod" ? "prod" : "local");
  return redirectWithNotice(request, "/unfinished", saved, ACTION_DETAIL[action]);
}
