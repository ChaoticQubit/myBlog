import "@myblog/ui/styles/admin/writing.css";
import { Empty, PageHead, Sheet } from "@myblog/ui/admin/parts";
import type { WritingRow } from "@myblog/ui/admin/WritingScreen";
import { listArticles } from "../../../lib/articles.ts";
import { resolveTarget } from "../../../lib/target.ts";
import { PageFrame } from "../page-frame.tsx";
import { WritingList } from "./WritingList.tsx";

export const dynamic = "force-dynamic";

async function rows(): Promise<WritingRow[] | null> {
  try {
    return (await listArticles()).map((each) => ({
      id: each.id,
      href: `/writing/${each.id}`,
      title: each.title,
      date: each.publishedOn,
      tags: each.tags,
      ready: each.status === "ready",
      state: each.state,
    }));
  } catch (error) {
    console.error("the essays could not be read", error instanceof Error && error.name);
    return null;
  }
}

/** The essays as the database has them now, or a fixed sentence when it cannot be read. */
export default async function WritingPage() {
  try {
    resolveTarget();
  } catch {
    return <PageFrame>{null}</PageFrame>;
  }
  const articles = await rows();
  return (
    <PageFrame>
      {articles ? (
        <WritingList articles={articles} />
      ) : (
        <>
          <PageHead title="Writing" />
          <Sheet>
            <Empty>
              <span role="alert">
                Your essays could not be read. Start the database with scripts/preview.sh, then
                reload this page.
              </span>
            </Empty>
          </Sheet>
        </>
      )}
    </PageFrame>
  );
}
