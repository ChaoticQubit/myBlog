import { productionDeps, searchResponse } from "../../../lib/search-api";

export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return searchResponse(new URL(request.url), productionDeps());
}
