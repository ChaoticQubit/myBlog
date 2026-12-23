"use client";

import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { invariant } from "../lib/invariant";

const ICONS = {
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z",
  writing: "M4 20l4-1L19 8l-3-3L5 16zM14 7l3 3",
  notes: "M6 3h9l4 4v14H6zM14 3v5h5M9 13h6M9 17h4",
  projects: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9",
  shelf: "M5 4h4v16H5zM10 4h4v16h-4zM16 5l3-1 3 15-3 1z",
  images: "M4 5h16v14H4zM4 16l5-5 5 5 2.5-2.5L20 17M15.5 9h.01",
  about: "M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-5 16-5 16 0",
  chat: "M4 5h16v11H10l-5 4v-4H4z",
  cv: "M6 3h12v18H6zM9 8h6M9 12h6M9 16h3",
  stats: "M5 20V11M12 20V4M19 20v-6",
  design:
    "M12 3a9 9 0 100 18c2 0 2-2 1-3s0-3 2-3h3c2 0 3-1 3-3 0-5-4-9-9-9zM7.5 11h.01M11 7.5h.01M15.5 8.5h.01",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  search: "M11 18a7 7 0 100-14 7 7 0 000 14zM16 16l4 4",
  mail: "M4 6h16v12H4zM4 7l8 6 8-6",
  rss: "M5 19h.01M5 12a7 7 0 017 7M5 5a14 14 0 0114 14",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 100-6 3 3 0 000 6z",
  plus: "M12 5v14M5 12h14",
  up: "M12 19V5M6 11l6-6 6 6",
  down: "M12 5v14M6 13l6 6 6-6",
} as const;

export type IconName = keyof typeof ICONS;
export type MenuItem = {
  href: string;
  label: string;
  icon: IconName;
  off?: boolean;
  count?: number;
};
export type Brand = { name: string; address: string };
export type MenuGroup = { label?: string; items: readonly MenuItem[] };
export type DatabaseState = "up" | "down";

type Props = {
  groups: readonly MenuGroup[];
  database: DatabaseState;
  settingsUnread?: boolean;
  refusal?: string;
  brand?: Brand;
  actions?: ReactNode;
  children: ReactNode;
};

const DATABASE_WORDS: Record<DatabaseState, string> = {
  up: "Database connected",
  down: "Database not answering",
};

const UNNAMED: Brand = { name: "Admin", address: "On this computer only" };

const holds = (href: string, pathname: string) =>
  href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="adm-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

/**
 * The frame for one address. The menu is a column beside the page on a wide screen and a
 * disclosure under a button on a narrow one. A refused connection withholds the page.
 */
export function FrameView({
  pathname,
  groups,
  database,
  settingsUnread,
  refusal,
  brand = UNNAMED,
  actions,
  children,
}: Props & { pathname: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const items = groups.flatMap((group) => group.items);
  invariant(
    new Set(items.map((item) => item.href)).size === items.length,
    "two menu entries share one address",
  );
  const current = items.find((item) => holds(item.href, pathname));

  useEffect(() => {
    if (!open) return;
    const links = menu.current;
    (
      links?.querySelector<HTMLElement>('[aria-current="page"]') ??
      links?.querySelector<HTMLElement>("a")
    )?.focus();
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open]);

  return (
    <div className="admin">
      <a className="skip-link" href="#admin-content">
        Skip to content
      </a>
      <aside className="adm-side" aria-label="Site and menu">
        <div className="adm-brand">
          <span className="adm-mark" aria-hidden="true">
            {[...brand.name][0]?.toUpperCase()}
          </span>
          <span>
            <strong>{brand.name}</strong>
            <span>{brand.address}</span>
          </span>
        </div>
        <button
          ref={button}
          type="button"
          className="adm-toggle"
          aria-expanded={open}
          aria-controls="admin-menu"
          onClick={() => setOpen((value) => !value)}
        >
          Menu
        </button>
        <div ref={menu} id="admin-menu" className="adm-menu" data-open={open}>
          <nav aria-label="Admin sections">
            {groups.map((each) => (
              <div key={each.label ?? "start"}>
                {each.label ? <p className="adm-group">{each.label}</p> : null}
                <ul aria-label={each.label}>
                  {each.items.map((item) => (
                    <li key={item.href}>
                      <a href={item.href} aria-current={item === current ? "page" : undefined}>
                        <Icon name={item.icon} />
                        {item.label}
                        {item.off ? <em>Off</em> : null}
                        {item.count ? (
                          <em data-count="">
                            {item.count}
                            <span className="adm-hidden"> not live</span>
                          </em>
                        ) : null}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <p className="adm-foot" data-database={database}>
            {DATABASE_WORDS[database]}
          </p>
        </div>
      </aside>
      <div className="adm-body">
        <header className="adm-top">
          <div className="adm-actions">{actions}</div>
        </header>
        <main id="admin-content" className="admin-main" tabIndex={-1}>
          {settingsUnread ? (
            <p className="admin-error" role="alert">
              The feature settings could not be read, so the menu does not mark what is off.
            </p>
          ) : null}
          {refusal === undefined ? (
            children
          ) : (
            <p className="admin-error" role="alert">
              The database connection is refused and nothing can be saved: {refusal}
            </p>
          )}
        </main>
      </div>
    </div>
  );
}

/**
 * The frame for every admin screen. It reads the address itself, so a page only wraps its
 * content in it.
 */
export function AdminFrame(props: Props) {
  return <FrameView pathname={usePathname()} {...props} />;
}
