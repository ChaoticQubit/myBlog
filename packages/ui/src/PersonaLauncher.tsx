"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { PersonaPanel } from "./PersonaPanel";

const COVERS = [
  "input",
  "textarea",
  "select",
  "[contenteditable='true']",
  ".fn-slot",
  ".fn-blocks",
  "sup a[data-footnote-ref]",
].join(",");

const kept = { open: false, opened: false, unavailable: false };

/**
 * The quiet "Ask Arman" control and its panel. It never opens by itself, it steps out of the way
 * while a field or footnote outside the panel has focus, and after a request fails with the
 * service off it says so for the rest of the tab. Every page mounts its own, so what it shows
 * is kept outside it.
 */
export function PersonaLauncher({ opener }: { opener: string }) {
  const pathname = usePathname();
  const [restored] = useState(kept.open);
  const [open, setOpen] = useState(kept.open);
  const [opened, setOpened] = useState(kept.opened);
  const [unavailable, setUnavailable] = useState(kept.unavailable);
  const [covered, setCovered] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    Object.assign(kept, { open, opened, unavailable });
  }, [open, opened, unavailable]);

  useEffect(() => {
    function onFocusIn(event: FocusEvent) {
      const target = event.target;
      setCovered(
        target instanceof Element &&
          !target.closest(".persona-panel") &&
          target.closest(COVERS) !== null,
      );
    }
    function onFocusOut() {
      setCovered(false);
    }
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  useEffect(() => {
    if (wasOpen.current && !open) button.current?.focus();
    wasOpen.current = open;
  }, [open]);

  function toggle() {
    setOpened(true);
    setOpen((value) => !value);
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        className="persona-launcher"
        aria-expanded={open}
        aria-controls={opened ? "persona-panel" : undefined}
        data-covered={covered && !open ? "true" : undefined}
        data-unavailable={unavailable ? "true" : undefined}
        onClick={toggle}
      >
        Ask Arman · AI{unavailable ? " (unavailable)" : ""}
      </button>
      {opened && (
        <PersonaPanel
          open={open}
          opener={opener}
          restored={restored}
          onClose={() => setOpen(false)}
          pathname={pathname}
          unavailable={unavailable}
          onUnavailable={() => setUnavailable(true)}
        />
      )}
    </>
  );
}
