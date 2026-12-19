import { afterPublicSave } from "../../../lib/deploy.ts";
import { deployNote } from "../../../lib/notice.ts";
import { judgeForm } from "../../../lib/resume-request.ts";
import { activateVersion, deleteVersion, uploadVersion } from "../../../lib/resume-store.ts";
import {
  checkDisplayedTarget,
  connectResolved,
  currentTarget,
  resolveTarget,
} from "../../../lib/target.ts";

export const dynamic = "force-dynamic";

const STATUSES = [
  "uploaded",
  "activated",
  "deleted",
  "active",
  "rejected",
  "missing",
  "unreadable",
] as const;
type Status = (typeof STATUSES)[number];

function refuse(status: number, message: string): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain" } });
}

function back(request: Request, status: Status, detail?: string): Response {
  const query = new URLSearchParams({ status });
  if (detail !== undefined) query.set("detail", detail.slice(0, 200));
  const host = request.headers.get("host") ?? "";
  return new Response(null, {
    status: 303,
    headers: { Location: `http://${host}/resume?${query}` },
  });
}

/**
 * The one write path of the résumé page: upload a new version, activate one, or delete an
 * inactive one. The proxy has already checked Host, Origin and the access key. Before any
 * body byte is read, the target must resolve and the headers must declare a form of a
 * bounded length; the displayed target in the body is checked right after it is parsed and
 * before the file or the database is touched. Only an activation changes the public site, so
 * only it asks for a deploy, and only on prod.
 */
export async function POST(request: Request): Promise<Response> {
  if (currentTarget() === "invalid") return refuse(409, "the admin target cannot be resolved");
  const verdict = judgeForm(
    request.headers.get("content-type"),
    request.headers.get("content-length"),
  );
  if (!verdict.ok) return back(request, "rejected", verdict.reason);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return back(request, "rejected", "the request body could not be read");
  }
  const check = checkDisplayedTarget(form.get("displayedTarget"), currentTarget());
  if (check === "invalid") return refuse(400, "missing displayed target");
  if (check === "stale") return refuse(409, "the target changed since this page was shown");
  const intent = form.get("intent");
  const resolved = resolveTarget();
  const connection = connectResolved(resolved);
  if (intent === "upload") {
    const file = form.get("file");
    if (!(file instanceof File)) return refuse(400, "a PDF file is required");
    const result = await uploadVersion(
      connection.sql,
      file.name,
      new Uint8Array(await file.arrayBuffer()),
    );
    return result.ok ? back(request, "uploaded") : back(request, "rejected", result.reason);
  }
  if (intent === "activate" || intent === "delete") {
    const raw = form.get("id");
    const id = typeof raw === "string" && /^[1-9]\d{0,15}$/.test(raw) ? Number(raw) : 0;
    if (id === 0) return refuse(400, "a version id is required");
    if (intent === "activate") {
      const status = await activateVersion(connection.sql, id);
      if (status !== "activated") return back(request, status);
      return back(request, status, deployNote(afterPublicSave(resolved)));
    }
    return back(request, await deleteVersion(connection.sql, id));
  }
  return refuse(400, "unknown intent");
}
