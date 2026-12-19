import type { ReactNode } from "react";

export type AdminTarget = "local" | "prod";
export type AdminNavItem = { slug: string; label: string };

type Props = {
  target: AdminTarget;
  sections: readonly AdminNavItem[];
  switchAction: (formData: FormData) => void | Promise<void>;
  children: ReactNode;
};

/**
 * Frame for every admin screen: navigation, the target switch and, in prod mode only,
 * the PRODUCTION banner. The banner is a status region so assistive tech announces it.
 */
export function AdminFrame({ target, sections, switchAction, children }: Props) {
  const next: AdminTarget = target === "prod" ? "local" : "prod";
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
        <form action={switchAction} className="admin-switch">
          <span className="admin-target">Target: {target}</span>
          <input type="hidden" name="target" value={next} />
          <button type="submit">Switch to {next}</button>
        </form>
      </header>
      <main className="admin-main">{children}</main>
    </div>
  );
}
