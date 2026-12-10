import { ThemeProvider as NextThemesProvider, useTheme } from "next-themes";
import type { ThemeProviderProps } from "next-themes";

import { DEFAULT_THEME, THEME_STORAGE_KEY } from "./lib/theme-bootstrap";

/**
 * next-themes, configured the same way in every app: light by default (#2356),
 * "system" still selectable, and the shared storage key that
 * `THEME_BOOTSTRAP_SCRIPT` and `theme-sync` read.
 */
export function ThemeProvider({ children, ...props }: ThemeProviderProps) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme={DEFAULT_THEME}
      storageKey={THEME_STORAGE_KEY}
      enableSystem
      disableTransitionOnChange
      {...props}
    >
      {children}
    </NextThemesProvider>
  );
}

export { useTheme };
