import "@myblog/ui/styles/admin/essay.css";
import { EssayScreen } from "@myblog/ui/admin/EssayScreen";
import { Empty, PageHead, Sheet } from "@myblog/ui/admin/parts";
import { notFound } from "next/navigation";
import { readEssayPage } from "../../../../lib/essay-page.ts";
import { readBrand } from "../../../../lib/sections.ts";
import { connectResolved, resolveTarget } from "../../../../lib/target.ts";
import { PageFrame } from "../../page-frame.tsx";
import { EssayRead } from "./EssayRead.tsx";

export const dynamic = "force-dynamic";

/** One essay to write or read. What it shows under Read is drawn here from the saved copy. */
export default async function Essay({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ view?: string; new?: string }>;
}) {
  try {
    resolveTarget();
  } catch {
    return <PageFrame>{null}</PageFrame>;
  }
  const { id } = await params;
  const query = await searchParams;
  let found: Awaited<ReturnType<typeof readEssayPage>> | undefined;
  try {
    found = await readEssayPage(id);
  } catch (error) {
    console.error("an essay could not be read", error instanceof Error && error.name);
  }
  if (found === null) notFound();
  if (found === undefined) {
    return (
      <PageFrame>
        <PageHead title="Writing" />
        <Sheet>
          <Empty>
            <span role="alert">
              This essay could not be read. Start the database with scripts/preview.sh, then reload
              this page.
            </span>
          </Empty>
        </Sheet>
      </PageFrame>
    );
  }
  const { page, essay } = found;
  const brand = await readBrand(() => connectResolved(resolveTarget()));
  const reading = query.view === "read";
  return (
    <PageFrame>
      <EssayScreen
        key={page.id}
        essay={page}
        site={brand?.address ?? "your-site"}
        read={reading ? <EssayRead essay={essay} /> : null}
        readVersion={reading ? page.version : null}
        fresh={query.new === "1"}
      />
    </PageFrame>
  );
}
