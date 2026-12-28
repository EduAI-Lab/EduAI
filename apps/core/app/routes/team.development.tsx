/** Public development team page. No loader: signed-in visitors see it too. */
import type { Route } from "./+types/team.development";
import { TeamMemberCard } from "~/components/team-member-card";
import { TeamPage } from "~/components/team-page";
import { projectInfo } from "~/config/site";
import { teamMembers } from "~/config/team";

// Grouped by the card's position tag; roster order within a group.
const POSITION_ORDER = [
  "Project Lead",
  "Assistant Project Manager",
  "Developer",
  "Volunteer Developer",
];

const developers = teamMembers
  .filter((member) => member.teams?.includes("development"))
  .sort((a, b) => POSITION_ORDER.indexOf(a.position) - POSITION_ORDER.indexOf(b.position));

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
  return (
    <TeamPage
      heading="Development team"
      intro="The students who build EduAI. Open a profile to see what each person worked on."
      otherPage={{ to: "/team/research", label: "Meet the research team" }}
    >
      {developers.map((member) => (
        <TeamMemberCard key={member.id} member={member} />
      ))}
    </TeamPage>
  );
}
