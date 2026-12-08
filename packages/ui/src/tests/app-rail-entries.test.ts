import { describe, expect, it } from "vitest";
import {
  IconListCheck,
  IconMessageChatbot,
  IconMessages,
  IconPuzzle,
  IconSchool,
} from "@tabler/icons-react";

import type { LauncherApp } from "../app-launcher";
import { AI_TUTOR_TOOL, COURSE_CHAT_TOOL } from "../study-tools";
import { appRailEntries, appRailIcon, railListsApps } from "../nav-shell/app-rail-entries";

const app = (id: string, url = `https://${id}.test/`): LauncherApp =>
  ({ id, name: `App ${id}`, url }) as LauncherApp;

describe("appRailIcon", () => {
  it("uses the study tools' icons, the school for EduAI, the checklist for Question Maker, and the puzzle piece otherwise", () => {
    expect(appRailIcon("core")).toBe(IconSchool);
    expect(appRailIcon("course-chat")).toBe(IconMessages);
    expect(appRailIcon("ai-tutor")).toBe(IconMessageChatbot);
    expect(appRailIcon("question-maker")).toBe(IconListCheck);
    expect(appRailIcon("example")).toBe(IconPuzzle);
  });
});

describe("appRailEntries", () => {
  it("links each app not excluded, in launcher order, skipping apps with no URL", () => {
    const entries = appRailEntries(
      [app("core"), app("course-chat"), app("ai-tutor"), app("question-maker", "")],
      ["core", "ai-tutor"],
    );
    expect(entries).toEqual([
      {
        kind: "link",
        link: {
          key: "app-course-chat",
          label: "App course-chat",
          href: "https://course-chat.test/",
          icon: IconMessages,
          color: COURSE_CHAT_TOOL.color,
          description: "Ask AI about your course materials",
          tourId: "ask-ai",
          external: true,
        },
      },
    ]);
  });

  it("gives AI Tutor its own colour and leaves other apps uncoloured", () => {
    const entries = appRailEntries([app("ai-tutor"), app("example")], []);
    expect(entries.map((entry) => entry.kind === "link" && entry.link.color)).toEqual([
      AI_TUTOR_TOOL.color,
      undefined,
    ]);
  });

  it("tints EduAI and Question Maker with their app switcher colours, like AI Tutor", () => {
    const entries = appRailEntries(
      [
        { ...app("core"), color: "blue" },
        { ...app("question-maker"), color: "orange" },
      ],
      [],
    );
    expect(entries.map((entry) => entry.kind === "link" && entry.link.color)).toEqual([
      "blue",
      "orange",
    ]);
  });
});

describe("railListsApps", () => {
  it("lists apps on the rail for learners and teaching staff, not admins", () => {
    expect(railListsApps("STUDENT")).toBe(true);
    expect(railListsApps("TA")).toBe(true);
    expect(railListsApps("INSTRUCTOR")).toBe(true);
    expect(railListsApps(undefined)).toBe(true);
    expect(railListsApps("ADMIN")).toBe(false);
    expect(railListsApps("UNIT_ADMIN")).toBe(false);
  });
});
