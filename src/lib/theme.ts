import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

export type Theme = "light" | "dark";
export type ThemePreference = Theme | "system";

// Window backgrounds, matching --bg in each theme.
const BACKGROUNDS: Record<Theme, [number, number, number]> = {
  light: [236, 238, 242],
  dark: [13, 14, 17],
};

const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");

const STORAGE_KEY = "graphiq-studio.theme";

export function loadThemePreference(): ThemePreference {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === "light" || value === "dark" || value === "system") return value;
  } catch {
    // Storage can be unavailable; fall back to the default.
  }
  return "dark";
}

export function saveThemePreference(preference: ThemePreference) {
  try {
    localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // Not fatal: the theme just won't be remembered.
  }
}

/** The light or dark mode set in Windows. */
export function systemTheme(): Theme {
  return darkQuery().matches ? "dark" : "light";
}

export function resolveTheme(preference: ThemePreference): Theme {
  return preference === "system" ? systemTheme() : preference;
}

/** Switches the page's colours right away, without waiting for the window. */
export function setPageTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
}

/**
 * Applies a theme to the page, the title bar and the window background.
 * Returns the theme that ended up in use.
 */
export async function applyTheme(preference: ThemePreference): Promise<Theme> {
  setPageTheme(resolveTheme(preference));
  if (!("__TAURI_INTERNALS__" in window)) return resolveTheme(preference);
  const win = getCurrentWebviewWindow();
  // "system" hands the title bar (and the web view's colour scheme) back to Windows.
  await win.setTheme(preference === "system" ? null : preference).catch(() => {});
  const theme = resolveTheme(preference);
  setPageTheme(theme);
  await win.setBackgroundColor(BACKGROUNDS[theme]).catch(() => {});
  return theme;
}

/** Calls `onChange` when Windows switches between light and dark mode. */
export function watchSystemTheme(onChange: () => void): () => void {
  const query = darkQuery();
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
