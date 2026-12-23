import assert from "node:assert/strict";
import { shareOf } from "@myblog/site/pages/discovery";
import { articleSlugs } from "@myblog/site/pages/site";
import { CARD_SIZE, CARD_TYPE, card } from "../../../lib/card";
import { openSite } from "../../../lib/site-data";

export const dynamicParams = false;
export const alt = "Essay";
export const size = CARD_SIZE;
export const contentType = CARD_TYPE;

type Params = { slug: string };

export async function generateStaticParams(): Promise<Params[]> {
  const site = await openSite();
  return site ? articleSlugs(site.index).map((slug) => ({ slug })) : [];
}

export default async function EssayCard({ params }: { params: Promise<Params> }) {
  const { slug } = await params;
  const site = await openSite();
  const article = site?.index.articles.find((candidate) => candidate.slug === slug);
  assert.ok(site && article, `no published essay has the slug ${slug}`);
  return card(shareOf(article).title, site.index.settings.name);
}
