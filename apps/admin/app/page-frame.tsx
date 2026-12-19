import { AdminFrame } from "@myblog/ui/AdminFrame";
import type { ReactNode } from "react";
import { SECTIONS } from "../lib/sections.ts";
import { resolveTarget } from "../lib/target.ts";

export const SWITCH_PATH = "/connection";

/**
 * Wraps one page in the admin frame.
 * The target is resolved on each render of the page, which runs on every navigation,
 * so the banner and the displayed target never outlive a change of the target file.
 * When the target cannot be resolved the frame shows the error and the reset form only.
 */
export function PageFrame({ children }: { children: ReactNode }) {
  try {
    const { target } = resolveTarget();
    return (
      <AdminFrame target={target} sections={SECTIONS} switchPath={SWITCH_PATH}>
        {children}
      </AdminFrame>
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    return (
      <AdminFrame target="invalid" error={message} sections={SECTIONS} switchPath={SWITCH_PATH}>
        {null}
      </AdminFrame>
    );
  }
}
