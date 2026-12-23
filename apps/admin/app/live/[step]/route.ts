import { liveRoutes } from "../../../lib/make-live.ts";

export const dynamic = "force-dynamic";

const routes = liveRoutes();
const posts = new Map([
  ["release", routes.release],
  ["back", routes.back],
  ["search", routes.search],
  ["rebuild", routes.rebuild],
]);

type Context = { params: Promise<{ step: string }> };

const missing = () => new Response("Not found", { status: 404 });

export async function GET(_request: Request, { params }: Context): Promise<Response> {
  return (await params).step === "review" ? routes.review() : missing();
}

export async function POST(request: Request, { params }: Context): Promise<Response> {
  const handler = posts.get((await params).step);
  return handler ? handler(request) : missing();
}
