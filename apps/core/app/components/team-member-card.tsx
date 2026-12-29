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
  compact?: boolean;
  /** Role for the term the card is listed under; defaults to the member's position. */
  role?: string;
  /** Dated roles for the profile, one line per term. */
  history?: string[];
}

export function TeamMemberCard({
  member,
  compact,
  role = member.position,
  history = [role],
}: TeamMemberCardProps) {
  return (
    <MemberCardShell
      member={member}
      compact={compact}
      tag={role}
      subtitle={member.title}
      headings={[member.title, ...(history.length ? history : [role])].filter(Boolean)}
    >
      {member.biography ? (
        <p className="text-sm leading-relaxed text-muted-foreground">{member.biography}</p>
      ) : null}

      {member.contribution ? (
        <ProfileSection icon={<IconBriefcase className="h-4 w-4" />} title="Contribution">
          <p className="text-sm leading-relaxed text-muted-foreground">{member.contribution}</p>
        </ProfileSection>
      ) : null}

      {member.techStack.length > 0 ? (
        <ProfileSection icon={<IconTools className="h-4 w-4" />} title="Tech stack">
          <div className="flex flex-wrap gap-1.5">
            {member.techStack.map((tech) => (
              <Badge key={tech} variant="outline">
                {tech}
              </Badge>
            ))}
          </div>
        </ProfileSection>
      ) : null}

      {member.codeSnippet ? (
        <ProfileSection icon={<IconSparkles className="h-4 w-4" />} title="Signature line">
          <pre className="overflow-x-auto rounded-[var(--radius-md)] border border-border bg-muted px-3 py-2">
            <code className="whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">
              {member.codeSnippet}
            </code>
          </pre>
        </ProfileSection>
      ) : null}

      {member.research ? (
        <OtherProfileLink to="/team/research" label="See their research profile" />
      ) : null}
    </MemberCardShell>
  );
}
