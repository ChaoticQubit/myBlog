import { type Part, settingsRoutes } from "../../../../lib/settings.ts";

export const dynamic = "force-dynamic";

const ROUTES = settingsRoutes();

/** Saves one settings row; every check lives in settingsRoutes. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ part: string }> },
): Promise<Response> {
  const { part } = await params;
  if (!Object.hasOwn(ROUTES, part)) return new Response("Not found", { status: 404 });
  return ROUTES[part as Part](request);
}
