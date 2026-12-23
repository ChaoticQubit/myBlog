import "@myblog/ui/styles/admin/shelf.css";
import { Empty, PageHead, Sheet } from "@myblog/ui/admin/parts";
import { ShelfScreen } from "@myblog/ui/admin/ShelfScreen";
import { readShelf } from "../../../lib/shelf.ts";
import { resolveTarget } from "../../../lib/target.ts";
import { PageFrame } from "../page-frame.tsx";

export const dynamic = "force-dynamic";

/**
 * The shelf as the database has it now. An unreadable database shows a fixed sentence, never the
 * error. A target that cannot be resolved is explained by the frame alone.
 */
export default async function ShelfPage() {
  try {
    resolveTarget();
  } catch {
    return <PageFrame>{null}</PageFrame>;
  }
  const data = await readShelf().catch((error: unknown) => {
    console.error("the shelf could not be read", error instanceof Error && error.name);
    return null;
  });
  return (
    <PageFrame>
      {data ? (
        <ShelfScreen data={data} saveUrl="/shelf/save" />
      ) : (
        <>
          <PageHead title="Shelf" />
          <Sheet>
            <Empty>
              <span role="alert">
                The shelf could not be read. Start the database with scripts/preview.sh, then reload
                this page.
              </span>
            </Empty>
          </Sheet>
        </>
      )}
    </PageFrame>
  );
}
