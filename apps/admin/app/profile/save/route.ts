import { handleProfileSave } from "../../../lib/profile.ts";

export const dynamic = "force-dynamic";

/** Saves the profile and the contact links; every check lives in handleProfileSave. */
export async function POST(request: Request): Promise<Response> {
  return handleProfileSave(request);
}
