import type { ReactNode } from "react";

/**
 * The one sentence under a page title that says what the page controls and where that
 * shows on the public site. Every admin page renders one, so no screen is a guessing game.
 */
export function PageIntro({ children }: { children: ReactNode }) {
  return <p className="page-intro">{children}</p>;
}

/**
 * The saved or failed message after a write, shown as a status region so assistive tech reads
 * it. The text always says what happened and when the public site will show it.
 */
export function AdminNotice({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <p className="admin-notice" role="status" data-testid={testId}>
      {children}
    </p>
  );
}
