"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { type PersonaPages, PersonaPanel } from "./PersonaPanel";

const COVERS = [
  "input",
  "textarea",
  "select",
  "[contenteditable='true']",
  ".fn-slot",
  ".fn-blocks",
  "sup a[data-footnote-ref]",
].join(",");

function covers(target: unknown): boolean {
  return (
    target instanceof Element &&
    !target.closest(".persona-panel") &&
    target.closest(COVERS) !== null
  );
}

/**
 * The quiet "Ask Arman" control and its panel. It never opens by itself, it steps out of the way
 * while a field or footnote outside the panel has focus, and after a request fails with the
 * service off it says so for the rest of the tab.
 */
export function PersonaLauncher({ opener, ...pages }: PersonaPages & { opener: string }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [covered, setCovered] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    function onFocusIn(event: FocusEvent) {
      setCovered(covers(event.target));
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

  const shownAt = useRef(pathname);

  useEffect(() => {
    if (shownAt.current === pathname) return;
    shownAt.current = pathname;
    setCovered(covers(document.activeElement));
  }, [pathname]);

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
          {...pages}
          onClose={() => setOpen(false)}
          pathname={pathname}
          unavailable={unavailable}
          onUnavailable={() => setUnavailable(true)}
        />
      )}
    </>
  );
}
