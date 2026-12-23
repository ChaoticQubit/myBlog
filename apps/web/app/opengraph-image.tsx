import { DEFAULT_SITE_IDENTITY } from "@myblog/site/settings";
import { CARD_SIZE, CARD_TYPE, card } from "../lib/card";
import { tagline } from "../lib/site";
import { indexSite } from "../lib/site-data";

export const dynamic = "force-static";
const siteName = () => indexSite()?.settings.name ?? DEFAULT_SITE_IDENTITY.name;

export const alt = siteName();
export const size = CARD_SIZE;
export const contentType = CARD_TYPE;

export default function SiteCard() {
  return card(tagline(indexSite()?.on("writing") ?? false), siteName());
}
