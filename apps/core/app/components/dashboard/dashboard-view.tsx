import { lazy, Suspense, useState } from "react";
import { CollapsibleSection, Spinner } from "@eduai/ui";
import { Link, useNavigate } from "react-router";
import { IconMessageCircle, IconChevronRight, IconBook, IconUser } from "@tabler/icons-react";

import {
  StatCard,
  COURSE_COLORS,
  QuickActionsPanel,
  type QuickAction,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@eduai/ui";
import { termLabel } from "@eduai/ui";
import { ScrollReveal } from "~/components/motion/scroll-reveal";
import { fetchChatTranscript, type ChatTranscript } from "~/hooks/api/use-chat-history";
import { formatRelativeTime, useFormatScope } from "~/lib/hydration-format";

// Only ever rendered inside the transcript dialog, and it pulls the heavy
// chat-message chunk (streamdown + shiki). Load it on open so the dashboard's
// initial bundle doesn't carry it (#1223).
const ChatTranscriptViewer = lazy(() =>
  import("~/components/chat/chat-transcript-viewer").then((m) => ({
    default: m.ChatTranscriptViewer,
  })),
);

// ── Types ──────────────────────────────────────────────────────────────────

export type DashboardStatDef = {
  label: string;
  value: string | number;
  /** Numeric percentage trend (positive = up, negative = down) */
  trend?: number;
  trendLabel?: string;
};

/** @deprecated Use `QuickAction` from `@eduai/ui` directly. */
export type DashboardQuickAction = QuickAction;

export type DashboardCourse = {
  id: string;
  code: string;
  name: string;
  term: string;
  year: number;
  /**
   * #1659 review: `/instructor/chat` only ever loads published courses and
   * falls back to `courses[0]` (or redirects if none) when asked for one
   * that isn't — so a card for an unpublished course must not send the
   * instructor there at all, rather than silently landing on the wrong
   * course or bouncing back.
   */
  isPublished: boolean;
  /**
   * #1666 review: `listCoursesForUser` includes active TA and published
   * STUDENT enrollment rows for a platform INSTRUCTOR too (not just courses
   * they teach), but `/instructor/chat`'s loader only lists courses with a
   * real active INSTRUCTOR enrollment — so a mixed-role user's card for a
   * course they merely take/TA must not link to the ops assistant either;
   * it would silently fall back to a different (actually-taught) course.
   */
  callerEnrollmentRole: string | null;
};

export type DashboardRecentChat = {
  id: string;
  title: string | null;
  preview: string | null;
  courseCode: string | null;
  courseName: string | null;
  userName: string | null;
  updatedAt: string;
};

export type DashboardViewProps = {
  stats: DashboardStatDef[];
  /** For non-admin roles — shows course list on the left panel */
  courses?: DashboardCourse[];
  /** coursesLoading shown while courses fetch resolves */
  coursesLoading?: boolean;
  /** For admin role — shows quick-action cards on the left panel */
  quickActions?: DashboardQuickAction[];
  /** Section title for left panel (defaults by role) */
  leftPanelTitle?: string;
  recentChats: DashboardRecentChat[];
  recentChatsLoading?: boolean;
  /** Optional analytics row (charts) rendered full-width below the stat cards. */
  analytics?: React.ReactNode;
  /**
   * #1659 review: where "New chat" and each course card's "Chat" button
   * navigate — defaults to the shared learning assistant (`/chat`,
   * `?courseCode=`-keyed). INSTRUCTOR's config points this at
   * `/instructor/chat` (id-keyed) instead, so instructors land on the
   * course-scoped ops assistant, not the learning one.
   */
  chatHref?: string;
  /**
   * What the course panel says when this role has no courses. A student can
   * finish registration before any instructor has added them to a course, so
   * that state needs copy naming the actual reason rather than the generic
   * "No courses found."
   */
  emptyCoursesMessage?: string;
};

// ── Sub-components ─────────────────────────────────────────────────────────

export function CourseListPanel({
  courses,
  loading,
  title,
  chatHref = "/chat",
  emptyMessage,
  framed = true,
}: {
  courses: DashboardCourse[];
  loading: boolean;
  title: string;
  chatHref?: string;
  /** Role-specific copy for the no-courses state (see `emptyCoursesMessage`). */
  emptyMessage?: string;
  /**
   * False when a parent card already supplies the border (the admin dashboard's
   * Courses card), so the rows are not boxed twice.
   */
  framed?: boolean;
}) {
  const navigate = useNavigate();
  const frame = framed ? "rounded-xl border border-border shadow-2xs bg-card" : "";
  if (loading) {
    return (
      <div className="rounded-xl border border-border overflow-hidden shadow-2xs bg-card">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="flex items-center gap-4 px-5 py-4 border-b border-border last:border-b-0 animate-pulse"
          >
            <div className="w-1 h-11 rounded-sm bg-muted shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="h-3.5 bg-muted rounded w-24" />
              <div className="h-3 bg-muted rounded w-48" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (courses.length === 0) {
    // A role that supplies its own copy also explains what to do about it, so
    // the "Browse courses" link is dropped there — /courses is scoped to the
    // caller's own enrolments, so it would only lead to a second empty list and
    // read as though the courses were merely hidden.
    if (emptyMessage) {
      return (
        <div className="rounded-xl border border-border bg-card shadow-2xs px-5 py-8 text-center">
          <p className="text-sm text-muted-foreground text-balance">{emptyMessage}</p>
        </div>
      );
    }

    return (
      <div className={`px-5 py-8 text-center ${frame}`}>
        <p className="text-sm text-muted-foreground">No courses found.</p>
        <Link
          to="/courses"
          className="mt-2 inline-block text-xs font-medium text-primary-text hover:underline"
        >
          Browse courses →
        </Link>
      </div>
    );
  }

  return (
    <div className={`overflow-hidden ${frame}`}>
      {courses.slice(0, 5).map((course, i) => (
        <Link
          key={course.id}
          to={`/courses/${course.id}`}
          className="flex items-center gap-4 px-5 py-[14px] border-b border-border last:border-b-0 hover:bg-muted/40 hover:-translate-y-px transition-all duration-200"
        >
          {/* color swatch */}
          <div
            className="w-1 h-11 rounded-sm shrink-0"
            style={{ background: COURSE_COLORS[i % COURSE_COLORS.length] }}
          />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-foreground">{course.code}</span>
              <span className="text-[11px] text-muted-foreground">
                {termLabel(course.term, course.year)}
              </span>
            </div>
            <div className="text-xs text-muted-foreground mt-0.5 truncate">{course.name}</div>
          </div>
          {/*
           * #1666 review (Stavan): this used to gate on the panel-wide
           * `chatHref` prop (role-derived: INSTRUCTOR → /instructor/chat,
           * everyone else → /chat) — but a mixed-role STUDENT/TA who really
           * teaches THIS course still landed on /chat for it, since their
           * platform role picks the STUDENT/TA config regardless of any
           * individual course's enrollment. Each row now decides for
           * itself, from its own recorded enrollment role, instead of
           * inheriting one blanket destination for the whole panel.
           */}
          {(() => {
            const rowChatHref =
              course.callerEnrollmentRole === "INSTRUCTOR" ? "/instructor/chat" : chatHref;
            const routesToInstructorChat = rowChatHref === "/instructor/chat";
            // #1659 review: /instructor/chat only ever loads published
            // courses (falling back to courses[0], or redirecting if none)
            // — so a card for an unpublished course must not link there at
            // all, rather than silently landing on a different course or
            // bouncing back.
            //
            // #1666 review: a row can also land here via the panel-wide
            // fallback (e.g. a TA'd course on the INSTRUCTOR dashboard,
            // whose default chatHref is already /instructor/chat) without
            // this caller actually teaching it — that must show the same
            // kind of disabled state, not open the ops assistant for a
            // course this row's own enrollment doesn't back.
            const notTeaching =
              routesToInstructorChat && course.callerEnrollmentRole !== "INSTRUCTOR";
            const unpublished = routesToInstructorChat && !course.isPublished;
            if (notTeaching || unpublished) {
              return (
                <span
                  title={
                    notTeaching
                      ? "You don't teach this course"
                      : "Publish this course to open the ops assistant for it"
                  }
                  className="shrink-0 px-3 py-1.5 text-xs font-medium text-muted-foreground rounded-md whitespace-nowrap border border-border cursor-not-allowed"
                >
                  {notTeaching ? "Not teaching" : "Unpublished"}
                </span>
              );
            }
            return (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={(e) => {
                      // Nested inside the row's <Link>; a nested <a> is invalid
                      // markup and hydration-mismatches, so navigate
                      // imperatively instead.
                      e.preventDefault();
                      e.stopPropagation();
                      // #1659 review: /instructor/chat keys its selector by
                      // course id (Course.code isn't globally unique); every
                      // other chat surface still keys by ?courseCode=.
                      const param =
                        rowChatHref === "/instructor/chat"
                          ? `courseId=${encodeURIComponent(course.id)}`
                          : `courseCode=${encodeURIComponent(course.code)}`;
                      navigate(`${rowChatHref}?${param}`);
                    }}
                    className="shrink-0 px-3 py-1.5 text-xs font-medium text-white rounded-md whitespace-nowrap"
                    style={{ background: "var(--primary)" }}
                  >
                    Chat
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {routesToInstructorChat
                    ? `Open the course assistant for ${course.code}`
                    : `Chat about ${course.code}`}
                </TooltipContent>
              </Tooltip>
            );
          })()}
        </Link>
      ))}
    </div>
  );
}

export function RecentChatsPanel({
  chats,
  loading,
}: {
  chats: DashboardRecentChat[];
  loading: boolean;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selectedChat, setSelectedChat] = useState<DashboardRecentChat | null>(null);
  const [transcript, setTranscript] = useState<ChatTranscript | null>(null);
  const formatScope = useFormatScope();
  const [transcriptLoading, setTranscriptLoading] = useState(false);

  const handleOpen = async (chat: DashboardRecentChat) => {
    setSelectedChat(chat);
    setDialogOpen(true);
    setTranscript(null);
    setTranscriptLoading(true);
    const data = await fetchChatTranscript(chat.id);
    setTranscript(data);
    setTranscriptLoading(false);
  };

  const handleClose = (open: boolean) => {
    setDialogOpen(open);
    if (!open) {
      setSelectedChat(null);
      setTranscript(null);
    }
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-border overflow-hidden shadow-2xs bg-card">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="px-5 py-[14px] border-b border-border last:border-b-0 animate-pulse space-y-2"
          >
            <div className="flex justify-between">
              <div className="h-3 bg-muted rounded w-16" />
              <div className="h-3 bg-muted rounded w-12" />
            </div>
            <div className="h-3.5 bg-muted rounded w-4/5" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <>
      <div className="rounded-xl border border-border overflow-hidden shadow-2xs bg-card h-full flex flex-col">
        {chats.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center px-5 py-8 text-center">
            <IconMessageCircle size={24} className="mb-2 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">No conversations yet.</p>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto">
            {chats.map((chat) => (
              <button
                key={chat.id}
                type="button"
                onClick={() => handleOpen(chat)}
                className="w-full text-left block px-5 py-[14px] border-b border-border last:border-b-0 hover:bg-muted/40 transition-colors cursor-pointer"
              >
                <div className="flex justify-between items-center mb-1">
                  <div className="flex items-center gap-2 min-w-0">
                    {chat.courseCode ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-primary-text shrink-0">
                        <IconBook size={11} />
                        {chat.courseCode}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-muted-foreground shrink-0">
                        <IconMessageCircle size={11} />
                        General
                      </span>
                    )}
                    {chat.userName && (
                      <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground truncate">
                        <IconUser size={10} className="shrink-0" />
                        <span className="truncate">{chat.userName}</span>
                      </span>
                    )}
                  </div>
                  {/* Recent chats are SSR'd (#1220). The scope pins the zone of
                      the older-than-a-week date (#1941); the suppress covers only
                      the wall-clock race at a minute boundary, and the scope's
                      post-hydration re-render corrects the text either way. */}
                  <span
                    suppressHydrationWarning
                    className="text-[11px] text-muted-foreground shrink-0 ml-2"
                  >
                    {formatRelativeTime(chat.updatedAt, formatScope)}
                  </span>
                </div>
                <p className="text-[13px] text-foreground leading-snug line-clamp-2">
                  {chat.title || chat.preview || "New conversation"}
                </p>
              </button>
            ))}
          </div>
        )}
      </div>

      <Dialog open={dialogOpen} onOpenChange={handleClose}>
        <DialogContent className="sm:max-w-2xl max-h-[80vh] overflow-y-auto rounded-xl">
          <DialogHeader>
            <DialogTitle>
              {selectedChat?.preview ?? selectedChat?.title ?? "Conversation"}
            </DialogTitle>
            <DialogDescription>
              {selectedChat?.userName ? `${selectedChat.userName}'s conversation` : "Conversation"}
              {selectedChat?.courseCode ? ` · ${selectedChat.courseCode}` : ""}
            </DialogDescription>
          </DialogHeader>
          {transcriptLoading ? (
            <div className="flex items-center justify-center py-16 text-muted-foreground">
              <Spinner size="md" />
            </div>
          ) : (
            <Suspense
              fallback={
                <div className="flex items-center justify-center py-16 text-muted-foreground">
                  <Spinner size="md" />
                </div>
              }
            >
              <ChatTranscriptViewer
                messages={transcript?.messages ?? []}
                ownerName={selectedChat?.userName}
                courseCode={selectedChat?.courseCode}
                continueChatId={transcript?.canEdit ? selectedChat?.id : undefined}
              />
            </Suspense>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

// ── Main layout component ──────────────────────────────────────────────────

export function DashboardView({
  stats,
  courses,
  coursesLoading = false,
  quickActions,
  leftPanelTitle,
  recentChats,
  recentChatsLoading = false,
  analytics,
  chatHref = "/chat",
  emptyCoursesMessage,
}: DashboardViewProps) {
  const showQuickActions = Boolean(quickActions && quickActions.length > 0);
  const panelTitle = leftPanelTitle ?? (showQuickActions ? "Quick actions" : "Your courses");
  // #1666 review (Stavan): "New chat" has no course of its own to key off,
  // so it can't route straight to a specific instructor-mode chat — but a
  // mixed-role STUDENT/TA who teaches at least one course should still land
  // on /instructor/chat (whose own course selector picks which one) rather
  // than the learning assistant, matching what the sidebar's Course
  // Assistant link already promises them.
  const hasTaughtCourse = courses?.some((c) => c.callerEnrollmentRole === "INSTRUCTOR") ?? false;
  const newChatHref = hasTaughtCourse ? "/instructor/chat" : chatHref;

  return (
    <div className="@container/dashboard flex flex-col gap-6 px-4 lg:px-6 pb-8">
      {/* Stat cards */}
      <div className="grid grid-cols-2 gap-3 @xl/dashboard:grid-cols-4">
        {stats.map((s, index) => (
          <ScrollReveal key={s.label} index={index} parallax={false}>
            <StatCard label={s.label} value={s.value} trend={s.trend} trendLabel={s.trendLabel} />
          </ScrollReveal>
        ))}
      </div>

      {/* Analytics charts */}
      {analytics && (
        <ScrollReveal index={3} parallax={false}>
          {/* The tour anchors on the whole section, not the charts: they start
              collapsed (#2248) and don't mount until expanded, so a chart
              anchor would make every new user's tour skip this step. */}
          <div data-tour="dashboard-analytics">
            <CollapsibleSection
              title="At a glance"
              storageKey="eduai.dashboard.analyticsCollapsed"
              // #2248: folded away by default so the dashboard isn't crowded.
              defaultCollapsed
            >
              {analytics}
            </CollapsibleSection>
          </div>
        </ScrollReveal>
      )}

      {/* 2-column body */}
      <div className="grid gap-5 @3xl/dashboard:grid-cols-[1fr_360px] @3xl/dashboard:items-stretch">
        {/* Left — courses or quick actions */}
        <ScrollReveal index={4} parallax={false}>
          <div>
            <div className="flex items-center justify-between mb-3.5">
              <h2 className="text-lg font-semibold text-foreground">{panelTitle}</h2>
              {!showQuickActions && (
                <Link
                  to="/courses"
                  className="flex items-center gap-0.5 text-xs font-medium text-primary-text hover:underline"
                >
                  Browse all <IconChevronRight size={13} />
                </Link>
              )}
            </div>
            {showQuickActions ? (
              <QuickActionsPanel actions={quickActions!} LinkComponent={Link} />
            ) : (
              <CourseListPanel
                courses={courses ?? []}
                loading={coursesLoading}
                title={panelTitle}
                chatHref={chatHref}
                emptyMessage={emptyCoursesMessage}
              />
            )}
          </div>
        </ScrollReveal>

        {/* Right — recent conversations */}
        <ScrollReveal index={5} parallax={false}>
          <div className="flex flex-col h-full">
            <div className="flex items-center justify-between mb-3.5">
              <h2 className="text-lg font-semibold text-foreground">Recent conversations</h2>
              <Link
                to={newChatHref}
                className="flex items-center gap-0.5 text-xs font-medium text-primary-text hover:underline"
              >
                New chat <IconChevronRight size={13} />
              </Link>
            </div>
            <div className="flex-1">
              <RecentChatsPanel chats={recentChats} loading={recentChatsLoading} />
            </div>
          </div>
        </ScrollReveal>
      </div>
    </div>
  );
}
