"use client";

import { useEffect, useState } from "react";
import { readStoredTheme, resolveTheme, type Theme, writeStoredTheme } from "./lib/theme";

function openStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
}

/**
 * Button that flips between dark and light for the open page.
 * The choice is stored when storage allows; otherwise it lasts until reload.
 */
export function ThemeSwitch({ opens = "dark" }: { readonly opens?: Theme }) {
  const [theme, setTheme] = useState<Theme>(opens);

  useEffect(() => {
    const applied = document.documentElement.dataset.theme;
    setTheme(applied ? resolveTheme(applied) : readStoredTheme(openStorage()));
  }, []);

  function toggle() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    applyTheme(next);
    writeStoredTheme(openStorage(), next);
    setTheme(next);
  }

  const dark = theme === "dark";
  return (
    <button type="button" className="icon-button" aria-pressed={dark} onClick={toggle}>
      <svg
        className="theme-icon-dark"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
      </svg>
      <svg
        className="theme-icon-light"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </svg>
      <span className="sr-only">Dark mode</span>
    </button>
  );
}
