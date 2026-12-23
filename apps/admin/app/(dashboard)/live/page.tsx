import { LiveScreen } from "@myblog/ui/admin/MakeLive";
import { withDatabase } from "../../../lib/database.ts";
import { readBackPlan, readHistory, readReview } from "../../../lib/make-live.ts";
import { PageFrame } from "../page-frame.tsx";

export const dynamic = "force-dynamic";

const unread = (error: unknown): null => {
  console.error("reading /live failed", error instanceof Error ? error.message : error);
  return null;
};

/**
 * The review and the list of earlier versions, or with `back` the list of what going back to
 * one of them would change.
 */
export default async function LivePage({
  searchParams,
}: {
  searchParams: Promise<{ back?: string | string[] }>;
}) {
  const { back } = await searchParams;
  if (typeof back === "string") {
    const plan = await withDatabase((c) => readBackPlan(c, back)).catch(unread);
    return (
      <PageFrame>
        <LiveScreen key={back} view="back" plan={plan} />
      </PageFrame>
    );
  }
  const review = await withDatabase(readReview).catch(unread);
  const releases = await withDatabase(readHistory).catch(unread);
  return (
    <PageFrame>
      <LiveScreen view="review" review={review} releases={releases} />
    </PageFrame>
  );
}
