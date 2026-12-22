import { CARD_SIZE, CARD_TYPE, card } from "../lib/card";
import { SITE_NAME } from "../lib/site";
import { indexSite, openSite } from "../lib/site-data";

export const dynamic = "force-static";
export const alt = indexSite()?.settings.name ?? SITE_NAME;
export const size = CARD_SIZE;
export const contentType = CARD_TYPE;

export default async function SiteCard() {
  const site = await openSite();
  return card("Essays and the work behind them", site?.index.settings.name);
}
