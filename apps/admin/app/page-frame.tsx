import { AdminFrame } from "@myblog/ui/admin/AdminFrame";
import { LiveButton } from "@myblog/ui/admin/MakeLive";
import type { ReactNode } from "react";
import { countWaiting } from "../lib/make-live.ts";
import { menuFor, readFrameState } from "../lib/sections.ts";
import { connectResolved, resolveTarget } from "../lib/target.ts";

/**
 * Wraps one page in the admin frame. Every page renders it, so each navigation checks the
 * database, the feature settings and the number of changes waiting again. `actions` sits in the top
 * bar, before the Make it live button.
 */
export async function PageFrame({
  actions,
  children,
}: {
  actions?: ReactNode;
  children: ReactNode;
}) {
  let refusal: string | undefined;
  try {
    resolveTarget();
  } catch (error) {
    refusal = error instanceof Error ? error.message : "unknown error";
  }
  const [state, waiting] = await Promise.all([
    readFrameState(() => connectResolved(resolveTarget())),
    countWaiting(),
  ]);
  return (
    <AdminFrame
      groups={menuFor(state.features)}
      database={state.database}
      settingsUnread={state.features === null}
      refusal={refusal}
      actions={
        <>
          {actions}
          <LiveButton count={waiting} />
        </>
      }
    >
      {children}
    </AdminFrame>
  );
}
