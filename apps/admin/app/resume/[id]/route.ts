import { versionBytes } from "../../../lib/resume-store.ts";
import { connectResolved, resolveTarget } from "../../../lib/target.ts";

export const dynamic = "force-dynamic";

/**
 * Streams one stored version to the owner for preview, active or not.
 * The proxy has already checked Host and the access key. The response is served as an
 * inline PDF that the browser must not sniff or embed.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!/^[1-9]\d{0,15}$/.test(id)) return new Response("not found", { status: 404 });
  const bytes = await versionBytes(connectResolved(resolveTarget()).sql, Number(id));
  if (bytes === undefined) return new Response("not found", { status: 404 });
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="resume-${id}.pdf"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
