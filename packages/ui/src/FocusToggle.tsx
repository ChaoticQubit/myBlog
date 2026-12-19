"use client";

import { useState } from "react";
import { invariant } from "./lib/invariant";

export type FocusToggleProps = {
  targetId: string;
  asideId: string;
};

/**
 * Hides or restores the margin of an essay by flipping `data-focus` on the
 * article. Scroll position and focus stay put and the URL does not change.
 */
export function FocusToggle({ targetId, asideId }: FocusToggleProps) {
  const [essayOnly, setEssayOnly] = useState(false);

  function toggle() {
    const container = document.getElementById(targetId);
    invariant(container, `focus target #${targetId} must exist`);
    const top = window.scrollY;
    const next = !essayOnly;
    container.dataset.focus = next ? "essay" : "context";
    setEssayOnly(next);
    if (window.scrollY !== top) window.scrollTo({ top, behavior: "instant" });
  }

  return (
    <button
      type="button"
      className="icon-button focus-toggle"
      aria-pressed={essayOnly}
      aria-controls={asideId}
      onClick={toggle}
    >
      {essayOnly ? "Show context" : "Just the essay"}
    </button>
  );
}
