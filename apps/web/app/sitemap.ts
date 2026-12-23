import { sitemap as entriesOf } from "@myblog/site/pages/discovery";
import type { MetadataRoute } from "next";
import { escapeXml } from "../lib/site";
import { openSite } from "../lib/site-data";

export const dynamic = "force-static";

/**
 * Next writes each address into the XML as it is, so it is escaped here.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const site = await openSite();
  if (!site) return [];
  return entriesOf(site.index).map(({ url, ...rest }) => ({ url: escapeXml(url), ...rest }));
}
