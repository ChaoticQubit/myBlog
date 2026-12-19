import { join } from "node:path";
import { loadEssays } from "@myblog/content/load";
import { CARD_SIZE, CARD_TYPE, card } from "../../../lib/card";

export const dynamicParams = false;
export const alt = "Essay";
export const size = CARD_SIZE;
export const contentType = CARD_TYPE;

const REPO_ROOT = join(process.cwd(), "..", "..");

type Params = { slug: string };

function published() {
  return loadEssays({ root: REPO_ROOT, env: process.env }).published;
}

export function generateStaticParams(): Params[] {
  return published().map((essay) => ({ slug: essay.front.slug }));
}

export default async function EssayCard({ params }: { params: Promise<Params> }) {
  const { slug } = await params;
  const essay = published().find((candidate) => candidate.front.slug === slug);
  if (!essay) throw new Error(`no published essay has the slug ${slug}`);
  return card(essay.front.title);
}
