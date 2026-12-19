import { ShelfEditor } from "@myblog/ui/ShelfEditor";
import { readNotice } from "../../lib/notice.ts";
import { listMedia } from "../../lib/shelf.ts";
import { connectResolved, resolveTarget } from "../../lib/target.ts";
import { PageFrame } from "../page-frame.tsx";

export const dynamic = "force-dynamic";

/**
 * Lists every media entry and its form for the displayed target.
 * A database failure shows a plain message in place of the list.
 */
export default async function ShelfPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[]; detail?: string | string[] }>;
}) {
  const text = readNotice(await searchParams);
  let resolved: ReturnType<typeof resolveTarget>;
  try {
    resolved = resolveTarget();
  } catch {
    return <PageFrame>{null}</PageFrame>;
  }
  try {
    const entries = await listMedia(connectResolved(resolved));
    return (
      <PageFrame>
        <ShelfEditor
          entries={entries}
          displayedTarget={resolved.target}
          saveAction="/shelf/save"
          notice={text}
        />
      </PageFrame>
    );
  } catch (error) {
    return (
      <PageFrame>
        <section>
          <h1>Shelf</h1>
          <p role="alert">
            The database is not reachable:{" "}
            {error instanceof Error ? error.message : "unknown error"}
          </p>
        </section>
      </PageFrame>
    );
  }
}
