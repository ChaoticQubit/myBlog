import { CARD_SIZE, CARD_TYPE, card } from "../lib/card";
import { SITE_NAME } from "../lib/site";

export const dynamic = "force-static";
export const alt = SITE_NAME;
export const size = CARD_SIZE;
export const contentType = CARD_TYPE;

export default function SiteCard() {
  return card("Essays and the work behind them");
}
