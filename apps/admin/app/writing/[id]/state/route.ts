import { readEssayStanding } from "../../../../lib/essay-page.ts";

export const dynamic = "force-dynamic";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const found = await readEssayStanding((await params).id);
    return found ? Response.json(found) : new Response("Not found", { status: 404 });
  } catch (error) {
    console.error("an essay's state could not be read", error instanceof Error && error.name);
    return new Response("Unavailable", { status: 500 });
  }
}
