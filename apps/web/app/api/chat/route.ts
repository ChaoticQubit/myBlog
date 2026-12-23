import { chatResponse, productionDeps } from "../../../lib/chat-api";
import { goneFromBuild } from "../../../lib/gone-from-build";

export const dynamic = "force-dynamic";

export function POST(request: Request): Response | Promise<Response> {
  return goneFromBuild("chat") ?? chatResponse(request, productionDeps(request));
}
