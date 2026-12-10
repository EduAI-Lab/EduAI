import { useRouteLoaderData } from "react-router";
import { IconBooks, IconHelp, IconMessagePlus, IconRobot } from "@tabler/icons-react";

import type { NavShellEntry, NavShellModel } from "@eduai/ui";
import { loadNavCourses, useSharedNavParts } from "~/components/layout/core-nav-model";
import type { User } from "~/lib/auth/types";
import type { loader as rootLoader } from "~/root";

/** Course Chat's id in the shared launcher registry. */
export const COURSE_CHAT_APP_ID = "course-chat";

/**
 * Course Chat's pages. They live in Core, but the shell presents them as an
 * app of their own (#1996): its own switcher tile and its own rail.
 */
export function isCourseChatPath(pathname: string): boolean {
  return /^\/(?:instructor\/)?chat(?:\/[^/]*)?\/?$/.test(pathname);
}

export type CourseChatNavOptions = {
  /** Starts a new chat in place; without it New chat is a plain link to `/chat`. */
  onNewChat?: () => void;
  /**
   * The open conversation's course, from `ChatChromeBridge` (review on
   * #2360) — feeds `useSharedNavParts`' `coreCourseId` so an admin's AI
   * Tutor/Question Maker top tiles deep-link into the course actually open,
   * the same way they already do from `/courses/:id`.
   */
  courseId?: string | null;
};

const loadChatNavCourses = () =>
  loadNavCourses((courseId) => `/chat?courseId=${encodeURIComponent(courseId)}`);

/**
 * Course Chat's rail: New chat, Courses (each
 * opens a chat about that course), Course Assistant for the staff the root
 * loader allows, and Help. No Dashboard or Administration: those are Core's.
 */
export function useCourseChatNavModel(
  user: User,
  onReportBug: (() => void) | undefined,
  { onNewChat, courseId }: CourseChatNavOptions,
): NavShellModel {
  const shared = useSharedNavParts(user, onReportBug, courseId);
  const rootData = useRouteLoaderData<typeof rootLoader>("root");

  const entries: NavShellEntry[] = [
    {
      kind: "link",
      link: {
        key: "new-chat",
        label: "New chat",
        href: "/chat",
        icon: IconMessagePlus,
        onClick: onNewChat
          ? (event) => {
              event.preventDefault();
              onNewChat();
            }
          : undefined,
      },
    },
  ];
  entries.push({ kind: "tray", tray: "courses", label: "Courses", icon: IconBooks });
  if (rootData?.canUseCourseAssistant) {
    entries.push({
      kind: "link",
      link: {
        key: "instructor-chat",
        label: "Course Assistant",
        href: "/instructor/chat",
        icon: IconRobot,
      },
    });
  }
  // Goes straight to Help & guide (#2351) — Report a bug is its own
  // separate rail tile, so a tray here would just duplicate it.
  entries.push({ kind: "tray", tray: "help", label: "Help", icon: IconHelp, href: "/help" });

  return {
    ...shared,
    entries,
    adminLinks: [],
    loadCourses: loadChatNavCourses,
    currentAppId: COURSE_CHAT_APP_ID,
  };
}
