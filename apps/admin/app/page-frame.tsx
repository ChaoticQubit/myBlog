import { AdminFrame } from "@myblog/ui/admin/AdminFrame";
import type { ReactNode } from "react";
import { menuFor, readBrand, readFrameState } from "../lib/sections.ts";
import { connectResolved, resolveTarget } from "../lib/target.ts";

/**
 * Wraps one page in the admin frame. Every page renders it, so each navigation checks the
 * database and the feature settings again. `actions` is the slot at the right of the top bar.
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
  const open = () => connectResolved(resolveTarget());
  const state = await readFrameState(open);
  const brand = state.database === "up" ? await readBrand(open) : null;
  return (
    <AdminFrame
      groups={menuFor(state.features)}
      database={state.database}
      settingsUnread={state.features === null}
      refusal={refusal}
      brand={brand ?? undefined}
      actions={actions}
    >
      {children}
    </AdminFrame>
  );
}
