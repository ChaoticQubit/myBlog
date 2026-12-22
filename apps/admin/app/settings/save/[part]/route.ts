import { connectionRoutes } from "../../../../lib/connections.ts";
import { settingsRoutes } from "../../../../lib/settings.ts";

export const dynamic = "force-dynamic";

const ROUTES = { ...settingsRoutes(), ...connectionRoutes() };

/** Saves one settings row or changes one service key; every check lives with its routes. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ part: string }> },
): Promise<Response> {
  const { part } = await params;
  if (!Object.hasOwn(ROUTES, part)) return new Response("Not found", { status: 404 });
  return ROUTES[part as keyof typeof ROUTES](request);
}
