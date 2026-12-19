import { join } from "node:path";
import { calendarDay } from "@myblog/content/frontmatter";
import { loadEssays } from "@myblog/content/load";
import { type FeedItem, renderFeed } from "../../lib/site";

export const dynamic = "force-static";

const REPO_ROOT = join(process.cwd(), "..", "..");

export function GET(): Response {
  const { published } = loadEssays({ root: REPO_ROOT, env: process.env });
  const items: FeedItem[] = published.flatMap(({ front }) =>
    front.date === undefined
      ? []
      : [
          {
            slug: front.slug,
            title: front.title,
            summary: front.summary,
            date: calendarDay(front.date),
          },
        ],
  );
  return new Response(renderFeed(items), {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8" },
  });
}
