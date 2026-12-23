import { backUp } from "../../../lib/backup.ts";

export const dynamic = "force-dynamic";

export async function POST(): Promise<Response> {
  const outcome = await backUp();
  return new Response(null, {
    status: 303,
    headers: { Location: `/settings/data?backup=${outcome.replace("_", "-")}` },
  });
}
