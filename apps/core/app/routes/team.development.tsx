/** Public development team page. No loader: signed-in visitors see it too. */
import { useState } from "react";
import { SegmentedControl } from "@eduai/ui";
import type { Route } from "./+types/team.development";
import { TeamMemberCard } from "~/components/team-member-card";
import { TeamPage } from "~/components/team-page";
import { projectInfo } from "~/config/site";
import { teamMembers } from "~/config/team";

// Grouped by the card's position tag. Within a group, these ids come first in
// this order (Ariq; then Ye, Ahab, Saad, Abdullah, Evan, Al-Ameen), then roster order.
const POSITION_ORDER = [
  "Project Lead",
  "Assistant Project Manager",
  "Developer",
  "Volunteer Developer",
];
const FIRST = [17, 15, 7, 12, 13, 14, 16];
const rank = (id: number) => (FIRST.includes(id) ? FIRST.indexOf(id) : FIRST.length);

const developers = teamMembers
  .filter((member) => member.teams?.includes("development"))
  .sort(
    (a, b) =>
      POSITION_ORDER.indexOf(a.position) - POSITION_ORDER.indexOf(b.position) ||
      rank(a.id) - rank(b.id),
  );

const LEVELS = [
  { value: "All", label: "All" },
  { value: "Project Lead", label: "Project Leads" },
  { value: "Assistant Project Manager", label: "Assistant Project Managers" },
  { value: "Developer", label: "Developers" },
  { value: "Volunteer Developer", label: "Volunteers" },
];

export function meta(_args: Route.MetaArgs) {
  return [
    { title: `Development team: ${projectInfo.title}` },
    {
      name: "description",
      content: "The students who build EduAI at UBC Okanagan, and what each of them works on.",
    },
  ];
}

export default function DevelopmentTeamPage() {
  const [level, setLevel] = useState("All");
  const shown = developers.filter((member) => level === "All" || member.position === level);

  return (
    <TeamPage
      heading="Development team"
      intro="The students who build EduAI. Open a profile to see what each person worked on."
      otherPage={{ to: "/team/research", label: "Meet the research team" }}
      filter={
        <SegmentedControl
          ariaLabel="Filter by level"
          options={LEVELS}
          value={level}
          onValueChange={setLevel}
          className="max-w-full flex-wrap"
        />
      }
    >
      {shown.map((member) => (
        <TeamMemberCard key={member.id} member={member} />
      ))}
    </TeamPage>
  );
}
