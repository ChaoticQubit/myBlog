import "@myblog/ui/styles/admin/editor.css";
import "@myblog/ui/styles/admin/about.css";
import { AboutScreen } from "@myblog/ui/admin/AboutScreen";
import { Empty, PageHead, Sheet } from "@myblog/ui/admin/parts";
import { readAbout } from "../../../lib/about.ts";
import { currentTarget, resolveTarget } from "../../../lib/target.ts";
import { PageFrame } from "../page-frame.tsx";

export const dynamic = "force-dynamic";

/**
 * Who you are, as the database has it now. An unreadable database shows a fixed sentence, never
 * the error. A target that cannot be resolved is explained by the frame alone.
 */
export default async function AboutPage() {
  const target = currentTarget();
  try {
    resolveTarget();
  } catch {
    return <PageFrame>{null}</PageFrame>;
  }
  const data = await readAbout().catch((error: unknown) => {
    console.error("About you could not be read", error instanceof Error && error.name);
    return null;
  });
  return (
    <PageFrame>
      {data ? (
        <AboutScreen
          data={data}
          saveUrl="/about/save"
          resumeUrl="/resume/save"
          fileUrl="/resume"
          target={target}
        />
      ) : (
        <>
          <PageHead title="About you" />
          <Sheet>
            <Empty>
              <span role="alert">
                Your details could not be read. Start the database with scripts/preview.sh, then
                reload this page.
              </span>
            </Empty>
          </Sheet>
        </>
      )}
    </PageFrame>
  );
}
