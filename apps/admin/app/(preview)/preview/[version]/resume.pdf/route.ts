import { isPreviewVersion } from "@myblog/ui/lib/preview";
import { readPreviewResume } from "../../../../../lib/preview-site.ts";

export const dynamic = "force-dynamic";

/** The résumé of one version, saved and not shown: a frame cannot display a PDF everywhere. */
export async function GET(_request: Request, context: { params: Promise<{ version: string }> }) {
  const { version } = await context.params;
  const bytes = isPreviewVersion(version) ? await readPreviewResume(version) : undefined;
  if (bytes === undefined) return new Response("not found", { status: 404 });
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="resume.pdf"',
      "X-Content-Type-Options": "nosniff",
    },
  });
}
