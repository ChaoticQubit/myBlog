import { goneFromBuild } from "../../../lib/gone-from-build";
import { productionDeps, searchResponse } from "../../../lib/search-api";

export const dynamic = "force-dynamic";

export function GET(request: Request): Response | Promise<Response> {
  return goneFromBuild("search") ?? searchResponse(new URL(request.url), productionDeps());
}
