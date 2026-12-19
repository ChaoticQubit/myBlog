import { chatResponse, productionDeps } from "../../../lib/chat-api";

export const dynamic = "force-dynamic";

export function POST(request: Request): Promise<Response> {
  return chatResponse(request, productionDeps(request));
}
