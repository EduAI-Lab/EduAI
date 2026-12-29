/** The research profile template, used by /team/research. */
import { Badge } from "@eduai/ui";
import { IconBulb, IconLink, IconUsers } from "@tabler/icons-react";
import { MemberCardShell, OtherProfileLink, ProfileSection } from "~/components/member-card-shell";
import type { ResearchProfile, TeamMember } from "~/config/team";

export interface ResearchMemberCardProps {
  member: TeamMember & { research: ResearchProfile };
}

export function ResearchMemberCard({ member }: ResearchMemberCardProps) {
  const { programs, topic, summary, supervisors, links } = member.research;
  const programBadges = (
    <div className="flex flex-wrap gap-1.5">
      {programs.map((program) => (
        <Badge key={program} variant="outline" className="whitespace-normal">
          {program}
        </Badge>
      ))}
    </div>
  );

  return (
    <MemberCardShell
      member={member}
      compact
      subtitle={topic}
      headings={[]}
      details={
        <>
          <p className="text-sm text-foreground">{programs.join(" · ")}</p>
          <p className="text-sm text-muted-foreground">Supervised by {supervisors.join(", ")}</p>
        </>
      }
    >
      {programBadges}

      {topic ? (
        <ProfileSection icon={<IconBulb className="h-4 w-4" />} title="Research topic">
          <p className="text-sm leading-relaxed text-muted-foreground">{topic}</p>
        </ProfileSection>
      ) : null}

      <ProfileSection icon={<IconUsers className="h-4 w-4" />} title="Supervised by">
        <p className="text-sm leading-relaxed text-muted-foreground">{supervisors.join(", ")}</p>
      </ProfileSection>

      <p className="text-sm leading-relaxed text-muted-foreground">{member.biography}</p>

      {summary ? (
        <ProfileSection icon={<IconBulb className="h-4 w-4" />} title="Research summary">
          <p className="text-sm leading-relaxed text-muted-foreground">{summary}</p>
        </ProfileSection>
      ) : null}

      {links?.length ? (
        <ProfileSection icon={<IconLink className="h-4 w-4" />} title="Links">
          <ul className="space-y-1">
            {links.map((link) => (
              <li key={link.href}>
                <a
                  href={link.href}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sm text-primary-text underline underline-offset-4"
                >
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </ProfileSection>
      ) : null}

      {member.teams?.includes("development") ? (
        <OtherProfileLink to="/team/development" label="See their development profile" />
      ) : null}
    </MemberCardShell>
  );
}
