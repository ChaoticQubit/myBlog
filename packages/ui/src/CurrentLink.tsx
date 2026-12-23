"use client";

import Link from "next/link";
import { usePathname, useSelectedLayoutSegment } from "next/navigation";
import type { ReactNode } from "react";
import { invariant } from "./lib/invariant";

/**
 * A menu item that carries aria-current="page" while the visitor is on its page or below it, and
 * never on a not-found page, whose built HTML does not know the address it answers.
 */
export function CurrentLink({ href, children }: { href: string; children: ReactNode }) {
  invariant(href.startsWith("/"), "a menu item is a path on this site");
  const path = usePathname();
  const missing = useSelectedLayoutSegment() === "/_not-found";
  const below = href !== "/" && path?.startsWith(`${href}/`);
  const current = !missing && (path === href || below);
  return (
    <Link href={href} aria-current={current ? "page" : undefined}>
      {children}
    </Link>
  );
}
