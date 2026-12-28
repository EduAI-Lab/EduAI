/**
 * The developer profile template. Used by the landing page's Faculty grid and
 * /team/development.
 */
import { Badge } from "@eduai/ui";
import { IconBriefcase, IconSparkles, IconTools } from "@tabler/icons-react";
import { MemberCardShell, OtherProfileLink, ProfileSection } from "~/components/member-card-shell";
import type { TeamMember } from "~/config/team";

export interface TeamMemberCardProps {
  member: TeamMember;
}

export function TeamMemberCard({ member }: TeamMemberCardProps) {
  return (
    <MemberCardShell
      member={member}
      tag={member.position}
      subtitle={member.title}
      headings={[member.title, member.position]}
    >
      <p className="text-sm leading-relaxed text-muted-foreground">{member.biography}</p>

      <ProfileSection icon={<IconBriefcase className="h-4 w-4" />} title="Contribution">
        <p className="text-sm leading-relaxed text-muted-foreground">{member.contribution}</p>
      </ProfileSection>

      <ProfileSection icon={<IconTools className="h-4 w-4" />} title="Tech stack">
        <div className="flex flex-wrap gap-1.5">
          {member.techStack.map((tech) => (
            <Badge key={tech} variant="outline">
              {tech}
            </Badge>
          ))}
        </div>
      </ProfileSection>

      <ProfileSection icon={<IconSparkles className="h-4 w-4" />} title="Signature line">
        <pre className="overflow-x-auto rounded-[var(--radius-md)] border border-border bg-muted px-3 py-2">
          <code className="whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">
            {member.codeSnippet}
          </code>
        </pre>
      </ProfileSection>

      {member.research ? (
        <OtherProfileLink to="/team/research" label="See their research profile" />
      ) : null}
    </MemberCardShell>
  );
}
