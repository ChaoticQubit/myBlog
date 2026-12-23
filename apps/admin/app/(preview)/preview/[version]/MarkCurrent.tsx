"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/**
 * Marks the menu item of the page shown. The menu compares its links with the address, which here
 * carries the preview's prefix, so it marks none by itself.
 */
export function MarkCurrent({ base }: { base: string }) {
  const address = usePathname();
  useEffect(() => {
    const path = address.slice(base.length) || "/";
    for (const link of document.querySelectorAll("nav a[href^='/']")) {
      const href = link.getAttribute("href") ?? "";
      if (path === href || (href !== "/" && path.startsWith(`${href}/`))) {
        link.setAttribute("aria-current", "page");
      }
    }
  }, [address, base]);
  return null;
}
