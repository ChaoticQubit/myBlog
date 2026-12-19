import { MAX_PDF_BYTES } from "../../../lib/resume-pdf.ts";
import { activateVersion, uploadVersion } from "../../../lib/resume-store.ts";
import {
  checkDisplayedTarget,
  connectResolved,
  currentTarget,
  resolveTarget,
} from "../../../lib/target.ts";

export const dynamic = "force-dynamic";

const STATUSES = ["uploaded", "activated", "rejected", "missing", "unreadable"] as const;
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
 * The one write path of the résumé page: upload a new version or activate an existing one.
 * The proxy has already checked Host, Origin and the access key. The displayed target is
 * checked before the body is read as a file or the database is touched.
 */
export async function POST(request: Request): Promise<Response> {
  const form = await request.formData();
  const check = checkDisplayedTarget(form.get("displayedTarget"), currentTarget());
  if (check === "invalid") return refuse(400, "missing displayed target");
  if (check === "stale") return refuse(409, "the target changed since this page was shown");
  const intent = form.get("intent");
  const connection = connectResolved(resolveTarget());
  if (intent === "upload") {
    const file = form.get("file");
    if (!(file instanceof File)) return refuse(400, "a PDF file is required");
    if (file.size > MAX_PDF_BYTES) {
      return back(request, "rejected", `the file is larger than ${MAX_PDF_BYTES} bytes`);
    }
    const result = await uploadVersion(
      connection.sql,
      file.name,
      new Uint8Array(await file.arrayBuffer()),
    );
    return result.ok ? back(request, "uploaded") : back(request, "rejected", result.reason);
  }
  if (intent === "activate") {
    const raw = form.get("id");
    const id = typeof raw === "string" && /^[1-9]\d{0,15}$/.test(raw) ? Number(raw) : 0;
    if (id === 0) return refuse(400, "a version id is required");
    return back(request, await activateVersion(connection.sql, id).then(statusOf));
  }
  return refuse(400, "unknown intent");
}

function statusOf(result: "activated" | "missing" | "unreadable"): Status {
  return result;
}
