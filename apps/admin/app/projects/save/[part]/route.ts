import { type ProjectPart, projectRoutes } from "../../../../lib/project-cards.ts";

export const dynamic = "force-dynamic";

const ROUTES = projectRoutes();

/** One change on the projects screen; every check lives in projectRoutes. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ part: string }> },
): Promise<Response> {
  const { part } = await params;
  if (!Object.hasOwn(ROUTES, part)) return new Response("Not found", { status: 404 });
  return ROUTES[part as ProjectPart](request);
}
