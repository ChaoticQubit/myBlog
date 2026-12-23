import type { ResumeAnswer } from "@myblog/ui/admin/AboutResume";
import { resumeFiles } from "../../../lib/about.ts";
import { judgeForm } from "../../../lib/resume-request.ts";
import { activateVersion, deleteVersion, uploadVersion } from "../../../lib/resume-store.ts";
import {
  checkDisplayedTarget,
  connectResolved,
  currentTarget,
  resolveTarget,
} from "../../../lib/target.ts";

export const dynamic = "force-dynamic";

const DOWN = "The database cannot be reached. Start it with scripts/preview.sh, then try again.";
const PROBLEMS = {
  missing: "That file is no longer stored. Reload the page.",
  unreadable: "That file did not pass the upload check. Remove it and upload it again.",
  active: "That file is the one in use. Choose another one first.",
} as const;

const reply = (answer: ResumeAnswer, status: number) => Response.json(answer, { status });
const refuse = (reason: string, status = 422) => reply({ ok: false, reason }, status);

const sentence = (reason: string) => {
  const words = reason.replace(/\d+ bytes/, "5 MB").replace(/ \(missing [^)]*\)/, "");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;
};

/**
 * The one write path of the résumé files: upload a file and use it, use an earlier one, or delete
 * one that is not in use. The proxy has already checked Host, Origin and the access key. Before
 * any body byte is read, the target must resolve and the headers must declare a form of a bounded
 * length; the displayed target in the body is checked before the file or the database is touched.
 */
export async function POST(request: Request): Promise<Response> {
  if (currentTarget() === "invalid")
    return refuse("The dashboard cannot tell which database to use. Reload the page.", 409);
  const verdict = judgeForm(
    request.headers.get("content-type"),
    request.headers.get("content-length"),
  );
  if (!verdict.ok) return refuse(sentence(verdict.reason));
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return refuse("The file could not be read. Try uploading it again.");
  }
  const check = checkDisplayedTarget(form.get("displayedTarget"), currentTarget());
  if (check === "invalid") return refuse("Reload the page and try again.", 400);
  if (check === "stale") return refuse("The page is out of date. Reload it and try again.", 409);
  const intent = form.get("intent");
  const file = form.get("file");
  const raw = form.get("id");
  const id = typeof raw === "string" && /^[1-9]\d{0,15}$/.test(raw) ? Number(raw) : 0;
  const upload = intent === "upload";
  if (
    upload ? !(file instanceof File) : id === 0 || (intent !== "activate" && intent !== "delete")
  ) {
    return refuse("Reload the page and try again.", 400);
  }
  try {
    const { sql } = connectResolved(resolveTarget());
    if (upload) {
      const sent = file as File;
      const bytes = new Uint8Array(await sent.arrayBuffer());
      const stored = await uploadVersion(sql, sent.name, bytes);
      if (!stored.ok) return refuse(sentence(stored.reason));
      const used = await activateVersion(sql, stored.id);
      if (used !== "activated") return refuse(PROBLEMS[used]);
    } else if (intent === "activate") {
      const used = await activateVersion(sql, id);
      if (used !== "activated") return refuse(PROBLEMS[used]);
    } else {
      const gone = await deleteVersion(sql, id);
      if (gone !== "deleted") return refuse(PROBLEMS[gone]);
    }
    return reply({ ok: true, files: await resumeFiles(sql) }, 200);
  } catch (error) {
    console.error("the résumé file could not be changed", error instanceof Error && error.name);
    return refuse(DOWN, 503);
  }
}
