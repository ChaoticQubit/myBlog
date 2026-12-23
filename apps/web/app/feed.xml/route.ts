import { feed } from "@myblog/site/pages/discovery";
import { notFound } from "next/navigation";
import { renderFeed } from "../../lib/site";
import { openSite } from "../../lib/site-data";

export const dynamic = "force-static";

export async function GET(): Promise<Response> {
  const site = await openSite();
  const channel = site && feed(site.index);
  if (!channel) notFound();
  return new Response(renderFeed(channel), {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8" },
  });
}
