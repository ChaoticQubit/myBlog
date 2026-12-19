export type Theme = "dark" | "light";

export const THEME_KEY = "arman.theme";

/**
 * Resolves a raw stored value to a theme.
 * Only the exact string "light" yields light; everything else is dark.
 */
export function resolveTheme(raw: unknown): Theme {
  return raw === "light" ? "light" : "dark";
}

/**
 * Reads the stored theme and never throws.
 * Missing, denied or corrupt storage resolves to dark.
 */
export function readStoredTheme(storage: Pick<Storage, "getItem"> | null | undefined): Theme {
  try {
    return resolveTheme(storage?.getItem(THEME_KEY));
  } catch {
    return "dark";
  }
}

/**
 * Persists the theme choice and never throws.
 * Returns false when storage is missing, denied or full.
 */
export function writeStoredTheme(
  storage: Pick<Storage, "setItem"> | null | undefined,
  theme: Theme,
): boolean {
  try {
    if (!storage) return false;
    storage.setItem(THEME_KEY, theme);
    return true;
  } catch {
    return false;
  }
}
