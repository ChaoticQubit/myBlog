import { AdminFrame } from "@myblog/ui/admin/AdminFrame";
import { LiveButton } from "@myblog/ui/admin/MakeLive";
import { PreviewButton } from "@myblog/ui/admin/Preview";
import { SaveBar } from "@myblog/ui/admin/SaveState";
import type { ReactNode } from "react";
import { countWaiting } from "../../lib/make-live.ts";
import { menuFor, readBrand, readFrameState } from "../../lib/sections.ts";
import { connectResolved, resolveTarget } from "../../lib/target.ts";

/**
 * Wraps one page in the admin frame. Every page renders it, so each navigation checks the
 * database, the feature settings and the number of changes waiting again. `actions` sits in the top
 * bar, before the Make it live button. A page that has counted already passes `waiting`.
 */
export async function PageFrame({
  actions,
  waiting: known,
  children,
}: {
  actions?: ReactNode;
  waiting?: number | null | Promise<number | null>;
  children: ReactNode;
}) {
  let refusal: string | undefined;
  try {
    resolveTarget();
  } catch (error) {
    refusal = error instanceof Error ? error.message : "unknown error";
  }
  const open = () => connectResolved(resolveTarget());
  const [state, waiting] = await Promise.all([
    readFrameState(open),
    known === undefined ? countWaiting() : known,
  ]);
  const brand = state.database === "up" ? await readBrand(open) : null;
  return (
    <AdminFrame
      groups={menuFor(state.features)}
      database={state.database}
      settingsUnread={state.features === null}
      refusal={refusal}
      brand={brand ?? undefined}
      actions={
        <>
          {actions}
          <SaveBar />
          <PreviewButton />
          <LiveButton count={waiting} />
        </>
      }
    >
      {children}
    </AdminFrame>
  );
}
