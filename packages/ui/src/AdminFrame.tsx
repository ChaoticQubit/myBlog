import type { ReactNode } from "react";
import { TargetForm } from "./TargetForm";

export type AdminTarget = "local" | "prod";
export type AdminState = AdminTarget | "invalid";
export type AdminNavItem = { slug: string; label: string };

type Props = {
  target: AdminState;
  error?: string;
  sections: readonly AdminNavItem[];
  switchPath: string;
  children: ReactNode;
};

/**
 * Frame for every admin screen: navigation, the target switch and, in prod mode only,
 * the PRODUCTION banner. The banner is a status region so assistive tech announces it.
 * An invalid target shows its error and the reset form, and withholds the page content.
 * Render it from each page, never from a layout, so every navigation redraws the target.
 */
export function AdminFrame({ target, error, sections, switchPath, children }: Props) {
  const next: AdminTarget = target === "local" ? "prod" : "local";
  const label = target === "invalid" ? "Reset to local" : `Switch to ${next}`;
  return (
    <div className="admin" data-target={target}>
      {target === "prod" ? (
        <div className="admin-banner" role="status">
          <strong>PRODUCTION</strong> Every write goes to the live database.
        </div>
      ) : null}
      <header className="admin-bar">
        <nav aria-label="Admin sections">
          <a href="/">Admin</a>
          <ul>
            {sections.map((section) => (
              <li key={section.slug}>
                <a href={`/${section.slug}`}>{section.label}</a>
              </li>
            ))}
          </ul>
        </nav>
        <TargetForm action={switchPath} displayedTarget={target} className="admin-switch">
          <span className="admin-target">Target: {target}</span>
          <input type="hidden" name="target" value={next} />
          <button type="submit">{label}</button>
        </TargetForm>
      </header>
      <main className="admin-main">
        {target === "invalid" ? (
          <p className="admin-error" role="alert">
            The target is invalid and every write is refused until it is reset: {error}
          </p>
        ) : (
          children
        )}
      </main>
    </div>
  );
}
