import { OverviewScreen } from "@myblog/ui/admin/Overview";
import { type Overview, readOverview } from "../../lib/overview.ts";
import { PageFrame } from "./page-frame.tsx";

async function Contents({ reading }: { reading: Promise<Overview | null> }) {
  return <OverviewScreen overview={(await reading)?.data ?? null} />;
}

export default function OverviewPage() {
  const reading = readOverview();
  return (
    <PageFrame waiting={reading.then((overview) => overview?.waiting ?? null)}>
      <Contents reading={reading} />
    </PageFrame>
  );
}
