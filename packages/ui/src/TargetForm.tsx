import type { ReactNode } from "react";

export type AdminState = "local" | "prod" | "invalid";

type Props = {
  action: string;
  displayedTarget: AdminState;
  className?: string;
  encType?: "multipart/form-data";
  children: ReactNode;
};

/**
 * The one form every state-changing admin control must use.
 * It posts the target the page displayed, so the server can refuse the write with 409
 * when the target has moved since the page rendered. A form with a file input sets
 * encType to multipart/form-data.
 */
export function TargetForm({ action, displayedTarget, className, encType, children }: Props) {
  return (
    <form method="post" action={action} className={className} encType={encType}>
      <input type="hidden" name="displayedTarget" value={displayedTarget} />
      {children}
    </form>
  );
}
