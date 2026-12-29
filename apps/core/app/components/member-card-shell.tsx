/**
 * The portrait, card and profile dialog shared by the developer and research
 * templates (team-member-card.tsx, research-member-card.tsx).
 */
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Card, Dialog, DialogContent, DialogTitle } from "@eduai/ui";
import { IconArrowRight } from "@tabler/icons-react";
import type { TeamMember } from "~/config/team";

/**
 * Stand-in portrait for members who would rather not publish a photo. It lives
 * in `public/`, which is served from the site root — the same `/public` prefix
 * strip the roster entries get below.
 */
const ANONYMOUS_PORTRAIT = "/anonymous.jpg";

/**
 * The member's photo, or the shared stand-in when they have not set one. The
 * card face and the dialog render the same image at different sizes, so the
 * sizing classes come in from the caller.
 */
function MemberPortrait({ member, className }: { member: TeamMember; className: string }) {
  return (
    <img
      src={member.image ? member.image.replace("/public", "") : ANONYMOUS_PORTRAIT}
      alt={member.name}
      loading="lazy"
      className={`${className} ${member.imagePosition ?? "object-top"}`}
    />
  );
}

export interface MemberCardShellProps {
  member: TeamMember;
  /** Directory row (team pages) in place of the portrait card (landing page). */
  compact?: boolean;
  /** Tag over the portrait's top-right corner; the role line in a row. */
  tag?: string;
  /** Line under the name on the portrait. */
  subtitle?: string;
  /** Extra card-face content between the portrait and "View profile". */
  details?: ReactNode;
  /** Lines under the name at the top of the dialog. */
  headings: string[];
  /** Dialog body below the headings. */
  children: ReactNode;
}

/**
 * One roster entry. The card face is deliberately sleek: the portrait carries
 * the name on a gradient scrim with a quiet "View profile" affordance, and the
 * profile itself lives one click away in the dialog. Every surface reads from
 * the shared tokens (@eduai/ui base.css) so the card follows the theme toggle.
 */
export function MemberCardShell({
  member,
  compact,
  tag,
  subtitle,
  details,
  headings,
  children,
}: MemberCardShellProps) {
  const [open, setOpen] = useState(false);

  return (
    <>
      {compact ? (
        <Card className="group relative flex flex-row flex-wrap overflow-visible items-start gap-4 p-4 transition-[border-color,box-shadow] hover:border-primary-text hover:shadow-lg focus-within:ring-2 focus-within:ring-ring">
          <MemberPortrait
            member={member}
            className="h-20 w-20 shrink-0 rounded-[var(--radius-md)] bg-muted object-cover"
          />
          <div className="min-w-0 flex-1 space-y-0.5">
            <h3 className="text-[15px] font-semibold leading-snug text-foreground">
              {member.name}
            </h3>
            {tag ? <p className="text-sm text-foreground">{tag}</p> : null}
            {subtitle ? <p className="text-sm text-muted-foreground">{subtitle}</p> : null}
            {details}
          </div>
          {/* Shown inline on touch screens. With a mouse or keyboard it drops over
              the row below on hover or focus, so the grid does not jump. */}
          {member.highlight ? (
            <p className="w-full text-sm leading-relaxed text-foreground [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:absolute [@media(hover:hover)]:inset-x-[-1px] [@media(hover:hover)]:top-[calc(100%-6px)] [@media(hover:hover)]:z-20 [@media(hover:hover)]:w-auto [@media(hover:hover)]:rounded-b-[var(--radius-lg)] [@media(hover:hover)]:border [@media(hover:hover)]:border-t-0 [@media(hover:hover)]:border-primary-text [@media(hover:hover)]:bg-card [@media(hover:hover)]:px-4 [@media(hover:hover)]:pb-3 [@media(hover:hover)]:pt-2 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:shadow-lg [@media(hover:hover)]:transition-opacity [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100">
              {member.highlight}
            </p>
          ) : null}
          {/* Covers the row, so the whole of it opens the profile. */}
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label={`View profile: ${member.name}`}
            className="absolute inset-0 cursor-pointer rounded-[inherit] outline-none"
          />
        </Card>
      ) : (
        <>
          {/* The card is NOT `role="button"`: that would make its subtree
          presentational, so the member's name would stop being reachable as a
          heading. The clickable surface is the real <button> at the bottom;
          the card only forwards a mouse click to it as a convenience. */}
          <Card
            onClick={() => setOpen(true)}
            className="group flex cursor-pointer flex-col overflow-hidden transition-colors hover:border-primary-text focus-within:ring-2 focus-within:ring-ring"
          >
            <div className="relative aspect-[4/5] w-full bg-muted">
              {/* Absolute, so a tall photo cannot stretch its box past 4:5. */}
              <MemberPortrait
                member={member}
                className="absolute inset-0 h-full w-full object-cover"
              />

              {/* Scrim so the overlaid name stays legible over any portrait. */}
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-transparent"
              />

              {tag ? (
                <span className="absolute right-2.5 top-2.5 inline-flex max-w-[70%] items-center rounded-full bg-black/25 px-2 py-0.5 text-[10px] font-medium tracking-wide text-white/85 backdrop-blur-sm">
                  {tag}
                </span>
              ) : null}

              <div className="absolute inset-x-3 bottom-3">
                <h3 className="text-[15.5px] font-bold leading-tight tracking-tight text-white drop-shadow-sm">
                  {member.name}
                </h3>
                {subtitle ? (
                  <p className="mt-0.5 text-xs font-medium text-white/80">{subtitle}</p>
                ) : null}
              </div>
            </div>

            {details}

            {/* Many of these buttons sit on a page, so the member's name goes
            into the accessible name to keep them distinguishable in a list of
            links and buttons, without changing the visible label. */}
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                setOpen(true);
              }}
              aria-label={`View profile: ${member.name}`}
              className="mt-auto flex w-full items-center justify-between px-3.5 py-2.5 text-left text-[12px] font-medium text-muted-foreground outline-none transition-colors group-hover:text-primary-text"
            >
              <span>View profile</span>
              <IconArrowRight
                aria-hidden="true"
                className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5"
              />
            </button>
          </Card>
        </>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] gap-0 overflow-hidden p-0 sm:max-w-4xl">
          <div className="flex max-h-[85vh] flex-col sm:flex-row">
            {/* Portrait: full height down the left, content scrolls on the right. */}
            <div className="relative w-full shrink-0 bg-muted sm:w-2/5 sm:self-stretch">
              {/* The short mobile banner shows the whole photo: cropping can cut off the face. */}
              <MemberPortrait
                member={member}
                className="h-72 w-full object-contain sm:h-full sm:object-cover"
              />
            </div>

            <div className="scrollbar-hover flex flex-1 flex-col gap-5 overflow-y-auto p-6">
              <div>
                <DialogTitle className="text-xl font-bold tracking-tight text-foreground">
                  {member.name}
                </DialogTitle>
                {headings.map((heading) => (
                  <p key={heading} className="mt-0.5 text-sm font-medium text-primary-text">
                    {heading}
                  </p>
                ))}
              </div>

              {children}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** A titled block inside the profile dialog. */
export function ProfileSection({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5 text-primary-text">
        {icon}
        <h4 className="text-sm font-medium text-foreground">{title}</h4>
      </div>
      {children}
    </div>
  );
}

/** Dialog link to a dual member's profile on the other team page. */
export function OtherProfileLink({ to, label }: { to: string; label: string }) {
  return (
    <Link
      to={to}
      className="self-start text-sm font-medium text-primary-text underline underline-offset-4"
    >
      {label}
    </Link>
  );
}
