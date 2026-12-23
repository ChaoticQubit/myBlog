import { robots as addressesOf } from "@myblog/site/pages/discovery";
import type { MetadataRoute } from "next";
import { openSite } from "../lib/site-data";

export const dynamic = "force-static";

export default async function robots(): Promise<MetadataRoute.Robots> {
  const site = await openSite();
  return {
    rules: { userAgent: "*", allow: "/" },
    ...(site ? addressesOf(site.index) : {}),
  };
}
