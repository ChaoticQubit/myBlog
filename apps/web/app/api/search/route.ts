import { productionDeps, searchResponse } from "../../../lib/search-api";
import { goneFromBuild } from "../../../lib/site-data";

export const dynamic = "force-dynamic";

export function GET(request: Request): Response | Promise<Response> {
  return goneFromBuild("search") ?? searchResponse(new URL(request.url), productionDeps());
}
