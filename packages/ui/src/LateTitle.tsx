"use client";

import { useEffect, useState } from "react";

const SETTLE_MS = 150;

/**
 * Says the title of a page to a screen reader when the framework did not. The framework reads the
 * title once, as the page changes, so a title that arrives a moment later is never announced.
 */
export function LateTitle() {
  const [late, setLate] = useState("");
  useEffect(() => {
    let known = document.title;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const compare = () => {
      const said = document.querySelector("next-route-announcer")?.shadowRoot?.textContent;
      setLate(said === known ? "" : known);
    };
    const watch = new MutationObserver(() => {
      if (document.title === "" || document.title === known) return;
      known = document.title;
      clearTimeout(settle);
      settle = setTimeout(compare, SETTLE_MS);
    });
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => {
      clearTimeout(settle);
      watch.disconnect();
    };
  }, []);
  return (
    <div className="sr-only" aria-live="assertive" data-late-title="">
      {late}
    </div>
  );
}
