/** Accent colour choices (#2303). Kept tiny so root.tsx's no-flash script can import it. */
export const UI_ACCENT_VALUES = ["default", "blue", "green", "purple", "orange"] as const;
export type UiAccent = (typeof UI_ACCENT_VALUES)[number];
