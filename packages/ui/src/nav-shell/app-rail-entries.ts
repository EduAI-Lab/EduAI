/**
 * @file The other EduAI apps as rail links (#2105). Learners and teaching
 * staff reach Course Chat, AI Tutor and Question Maker straight from the rail,
 * Canvas-style, instead of hunting for them in the app switcher. Every app
 * builds these entries here so the rail keeps the same apps whichever app you
 * switch into (#2245).
 */
import { IconListCheck, IconPuzzle, IconSchool, type Icon } from "@tabler/icons-react";

import type { LauncherApp } from "../app-launcher";
import { studyToolFor } from "../study-tools";
import type { NavShellEntry } from "./types";

/** Roles whose rail keeps the app switcher as the only way to other apps. */
export const SWITCHER_ONLY_ROLES: ReadonlySet<string> = new Set(["ADMIN", "UNIT_ADMIN"]);

/** Whether a role gets the other apps as rail links, not only in the switcher. */
export function railListsApps(role: string | null | undefined): boolean {
  return !SWITCHER_ONLY_ROLES.has(role ?? "");
}

/** An app's rail/card icon; unknown extras get the puzzle piece. */
export function appRailIcon(appId: string): Icon {
  const studyTool = studyToolFor(appId);
  if (studyTool) return studyTool.icon;
  // EduAI (Core) wears the same school icon as in the app switcher.
  if (appId === "core") return IconSchool;
  return appId === "question-maker" ? IconListCheck : IconPuzzle;
}

/**
 * Rail links for every launchable app except those in `exclude` (the current
 * app, and any the caller already lists another way). Apps with no URL
 * configured are left out. `apps` should already be filtered for the role.
 */
export function appRailEntries(
  apps: readonly LauncherApp[],
  exclude: readonly string[],
): NavShellEntry[] {
  return apps
    .filter((app) => !exclude.includes(app.id) && app.url)
    .map((app) => ({
      kind: "link",
      link: {
        key: `app-${app.id}`,
        label: app.name,
        href: app.url,
        icon: appRailIcon(app.id),
        // The study tools' accent, else the app switcher's colour (EduAI blue, QM orange).
        color: studyToolFor(app.id)?.color ?? app.color,
        description: studyToolFor(app.id)?.description,
        tourId: studyToolFor(app.id)?.tourId,
        external: true,
      },
    }));
}
