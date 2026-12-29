/** Public research team page. No loader: signed-in visitors see it too. */
import type { Route } from "./+types/team.research";
import { ResearchMemberCard } from "~/components/research-member-card";
import { TeamPage } from "~/components/team-page";
import { projectInfo } from "~/config/site";
import { teamMembers, type ResearchProfile, type TeamMember } from "~/config/team";

// Display order by id (Ahab, Saad, Stavan); anyone not listed follows in roster order.
const ORDER = [7, 12, 6];
const rank = (id: number) => (ORDER.includes(id) ? ORDER.indexOf(id) : ORDER.length);

const researchers = teamMembers
  .filter((member): member is TeamMember & { research: ResearchProfile } =>
    Boolean(member.research),
  )
  .sort((a, b) => rank(a.id) - rank(b.id));

export function meta(_args: Route.MetaArgs) {
  return [
    { title: `Research team: ${projectInfo.title}` },
    {
      name: "description",
      content: "Student research on EduAI at UBC Okanagan: topics and faculty supervisors.",
    },
  ];
}

export default function ResearchTeamPage() {
  return (
    <TeamPage
      heading="Research team"
      intro="Students doing research on EduAI, with their topics and faculty supervisors."
      otherPage={{ to: "/team/development", label: "Meet the development team" }}
    >
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {researchers.map((member) => (
          <ResearchMemberCard key={member.id} member={member} />
        ))}
      </div>
    </TeamPage>
  );
}
