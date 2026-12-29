/** Public development team page, grouped by term. No loader: signed-in visitors see it too. */
import type { Route } from "./+types/team.development";
import { TeamMemberCard } from "~/components/team-member-card";
import { TeamPage } from "~/components/team-page";
import { projectInfo } from "~/config/site";
import { TEAM_TERMS, teamMembers, type TeamMember } from "~/config/team";

const developers = teamMembers.filter((member) => member.teams?.includes("development"));
const byId = new Map(developers.map((member) => [member.id, member]));

// The tag follows the term: the same person can lead one and develop in another.
const developerRole = (member: TeamMember) =>
  member.position === "Volunteer Developer" ? member.position : "Developer";

const roleIn = (term: (typeof TEAM_TERMS)[number], member: TeamMember) =>
  term.leads.includes(member.id) ? term.leadRole : developerRole(member);

/** One line per term the member was on, shown in their profile. */
const history = (member: TeamMember) =>
  TEAM_TERMS.filter((term) => [...term.leads, ...term.developers].includes(member.id)).map(
    (term) => `${roleIn(term, member)}, ${term.dates}`,
  );

const groups = [
  ...TEAM_TERMS.map((term) => ({
    heading: term.name,
    dates: term.dates,
    cards: [...term.leads, ...term.developers].flatMap((id) => {
      const member = byId.get(id);
      return member ? [{ member, role: roleIn(term, member) }] : [];
    }),
  })),
  {
    heading: "Earlier team members",
    dates: "",
    cards: developers
      .filter((member) => history(member).length === 0)
      .map((member) => ({ member, role: developerRole(member) })),
  },
];

export function meta(_args: Route.MetaArgs) {
  return [
    { title: `Development team: ${projectInfo.title}` },
    {
      name: "description",
      content: "The students who build EduAI at UBC Okanagan, term by term.",
    },
  ];
}

export default function DevelopmentTeamPage() {
  return (
    <TeamPage
      heading="Development team"
      intro="The students who build EduAI, term by term. Open a profile to see what each person worked on."
      otherPage={{ to: "/team/research", label: "Meet the research team" }}
    >
      {groups.map((group) => (
        <section key={group.heading} className="mb-12">
          <h2 className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 border-b border-border pb-2 text-lg font-semibold text-foreground">
            <span>{group.heading}</span>{" "}
            <span className="text-sm font-normal text-muted-foreground">{group.dates}</span>
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {group.cards.map(({ member, role }) => (
              <TeamMemberCard
                key={member.id}
                compact
                member={member}
                role={role}
                history={history(member)}
              />
            ))}
          </div>
        </section>
      ))}
    </TeamPage>
  );
}
