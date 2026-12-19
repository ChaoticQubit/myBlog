import { HealthPanel } from "@myblog/ui/HealthPanel";
import { contentRoot } from "../../lib/essays.ts";
import { gatherHealth } from "../../lib/health.ts";
import { connectResolved, resolveTarget } from "../../lib/target.ts";
import { PageFrame } from "../page-frame.tsx";

export const dynamic = "force-dynamic";

/**
 * Shows the health of the displayed target in one place.
 * An unreachable database shows a plain message in place of the rows.
 */
export default async function HealthPage() {
  let resolved: ReturnType<typeof resolveTarget>;
  try {
    resolved = resolveTarget();
  } catch {
    return <PageFrame>{null}</PageFrame>;
  }
  try {
    const items = await gatherHealth(connectResolved(resolved), contentRoot());
    return (
      <PageFrame>
        <HealthPanel items={items} />
      </PageFrame>
    );
  } catch (error) {
    return (
      <PageFrame>
        <section>
          <h1>Health</h1>
          <p role="alert">
            The database is not reachable:{" "}
            {error instanceof Error ? error.message : "unknown error"}
          </p>
        </section>
      </PageFrame>
    );
  }
}
