"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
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
 * Masthead with the wordmark, primary navigation, search slot and theme switch.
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
            <button type="button" className="icon-button" aria-keyshortcuts="Control+K Meta+K">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <span>Search</span>
            </button>
            <ThemeSwitch />
          </div>
        </div>
      </div>
    </header>
  );
}
