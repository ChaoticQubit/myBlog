"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { SearchDialog } from "./SearchDialog";
import { ThemeSwitch } from "./ThemeSwitch";

const LINKS = [
  { href: "/", label: "Home" },
  { href: "/writing", label: "Writing" },
  { href: "/projects", label: "Projects" },
  { href: "/shelf", label: "Shelf" },
  { href: "/about", label: "About" },
] as const;

function isActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Masthead with the wordmark, primary navigation, search dialog and theme switch.
 * Every link is a plain anchor, so navigation works without JavaScript.
 */
export function Header() {
  const pathname = usePathname();
  return (
    <header className="site-header">
      <div className="page">
        <div className="bar">
          <Link className="brand" href="/">
            armansinghal.com
          </Link>
          <div className="controls">
            <nav aria-label="Primary">
              <ul className="nav-list">
                {LINKS.map((link) => {
                  const active = isActive(pathname, link.href);
                  return (
                    <li key={link.href}>
                      <Link href={link.href} aria-current={active ? "page" : undefined}>
                        {link.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </nav>
            <SearchDialog />
            <ThemeSwitch />
          </div>
        </div>
      </div>
    </header>
  );
}
