import { Link } from "react-router";
import { Card, CardContent, PageHeading } from "@eduai/ui";
import { IconArrowRight } from "@tabler/icons-react";
import { teamMembers } from "~/config/team";
import { TeamMemberCard } from "~/components/team-member-card";

const faculty = teamMembers.filter((member) => member.role === "professor");

const teamPages = [
  {
    to: "/team/development",
    title: "Development team",
    description: "The students who build EduAI.",
  },
  {
    to: "/team/research",
    title: "Research team",
    description: "Student research on EduAI and who supervises it.",
  },
];

/**
 * The landing page's #team section, anchored by the header's "Team" link:
 * faculty inline, students on their own two pages.
 */
export function TeamSection() {
  return (
    <section id="team" className="scroll-mt-20 py-20">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <PageHeading
          heading="Meet our team"
          banded={false}
          className="mb-12 text-center [&>div]:mx-auto"
          headingClassName="text-3xl lg:text-4xl font-bold text-foreground"
          subheading={
            <span className="mx-auto block max-w-3xl text-lg">
              We are an enthusiastic crew of UBC undergrads, graduate researchers, and faculty
              members passionate about making learning more engaging and accessible. Here are the
              people writing the code, training the models, and building EduAI.
            </span>
          }
        />

        <div className="space-y-12">
          <div>
            <h3 className="mb-5 text-xl font-semibold text-foreground">Faculty</h3>
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {faculty.map((member) => (
                <TeamMemberCard key={member.id} member={member} />
              ))}
            </div>
          </div>

          <div className="grid gap-5 sm:grid-cols-2">
            {teamPages.map((page) => (
              <Link
                key={page.to}
                to={page.to}
                className="group rounded-[var(--radius-lg)] outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Card className="h-full transition-colors group-hover:border-primary-text">
                  <CardContent className="flex items-center justify-between gap-4 p-6">
                    <div>
                      <h3 className="text-lg font-semibold text-foreground">{page.title}</h3>
                      <p className="mt-1 text-sm text-muted-foreground">{page.description}</p>
                    </div>
                    <IconArrowRight
                      aria-hidden="true"
                      className="h-5 w-5 shrink-0 text-primary-text transition-transform group-hover:translate-x-0.5"
                    />
                  </CardContent>
                </Card>
              </Link>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
