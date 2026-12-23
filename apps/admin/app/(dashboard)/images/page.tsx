import "@myblog/ui/styles/admin/images.css";
import { ImagesScreen } from "@myblog/ui/admin/ImagesScreen";
import { Empty, PageHead, Sheet } from "@myblog/ui/admin/parts";
import { listPictures } from "../../../lib/pictures.ts";
import { resolveTarget } from "../../../lib/target.ts";
import { PageFrame } from "../page-frame.tsx";

export const dynamic = "force-dynamic";

/**
 * The picture library as the database has it now. An unreadable database shows a fixed sentence,
 * never the error. A target that cannot be resolved is explained by the frame alone.
 */
export default async function ImagesPage() {
  try {
    resolveTarget();
  } catch {
    return <PageFrame>{null}</PageFrame>;
  }
  const pictures = await listPictures().catch((error: unknown) => {
    console.error("the pictures could not be read", error instanceof Error && error.name);
    return null;
  });
  return (
    <PageFrame>
      {pictures ? (
        <ImagesScreen
          pictures={pictures}
          listUrl="/pictures/list"
          uploadUrl="/pictures/upload"
          saveUrl="/pictures/save"
        />
      ) : (
        <>
          <PageHead title="Images" />
          <Sheet>
            <Empty>
              <span role="alert">
                The pictures could not be read. Start the database with scripts/preview.sh, then
                reload this page.
              </span>
            </Empty>
          </Sheet>
        </>
      )}
    </PageFrame>
  );
}
