/**
 * @file Instructor course view — the module list inside a single course.
 *
 * Route: /instructor/courses/:courseId
 * Auth: INSTRUCTOR
 * Loads: course detail and its module list, in parallel.
 * Owns: module CRUD entry points (add-module dialog), the cross-course module
 *       import dialog, and the per-module publish toggle.
 * Gotchas:
 *   - Publish cascade: a module can only be published while its parent
 *     course is published. The server enforces this; the UI reflects it via
 *     `blocked` and a tooltip explaining what to publish first. Unpublish
 *     cascades to lessons server-side — not handled here.
 *   - Optimistic publish via useOptimistic; failure rolls the base state
 *     back, which causes the optimistic patch to drop on the next render.
 *   - The import flow uses a request-id ref (modulesRequestIdRef) to ignore
 *     stale source-module fetches when the user changes the source course
 *     mid-load.
 * Related: routes/instructor.tsx (parent), routes/instructor.module.tsx (child)
 */
import type { FormEvent } from "react";
import { useEffect, useMemo, useOptimistic, useRef, useState } from "react";
import {
  Link,
  useNavigate,
  useNavigation,
  useParams,
  useSearchParams,
  type ShouldRevalidateFunctionArgs,
} from "react-router";
import { toast } from "sonner";
import { IconDownload, IconEye, IconLayoutGrid, IconPlus } from "@tabler/icons-react";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  Checkbox,
  DetailPageScaffold,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Label,
  PageTabs,
  PageTabsContent,
  termLabel,
  type CourseNavConfig,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SortableProvider,
  SortableItem,
  DragHandle,
  Textarea,
} from "@eduai/ui";
import { PublishMenu } from "../components/PublishMenu";
import { PublishConfirmDialog } from "../components/PublishConfirmDialog";
import { publishLessons, unpublishedLessons } from "~/lib/publish-cascade";
import { ContentList, ContentListRow } from "../components/courses/ContentListRow";
import { CourseNextSteps } from "../components/courses/CourseNextSteps";
import { CourseBannerMenu } from "../components/courses/CourseBannerMenu";
import { useCoursePublishToggle } from "../components/courses/useCoursePublishToggle";
import {
  BANNER_PRIMARY_ACTION_CLASS,
  BANNER_SECONDARY_ACTION_CLASS,
  BannerBadge,
  CourseHeader,
} from "../components/layout/CourseHeader";
import { titleName } from "~/lib/course-title";
import {
  accentForCourse,
  courseCode,
  courseName,
  courseTerm,
  courseYear,
} from "../lib/course-display";
import api, { FULL_TREE_READ_PAGE_SIZE } from "../lib/api";
import type { ModuleCreatePayload } from "../lib/api";
import type { Course, Lesson, Module } from "../lib/types";
import type { BankQuestion } from "../lib/bankQuestionToActivityDraft";
import type { Route } from "./+types/instructor.course";
import { requireClientUser } from "~/lib/client-auth";
import { useLocalUser } from "../hooks/useLocalUser";
import { useAtPermissions } from "../hooks/useAtPermissions";
import { CourseAnalyticsPanel } from "../components/courses/CourseAnalyticsPanel";
import { CourseTopicsHeroAction } from "../components/courses/CourseTopicsHeroAction";
import { CourseFeedbackPanel } from "../components/courses/CourseFeedbackPanel";
import { CourseSubmissionsPanel } from "../components/courses/CourseSubmissionsPanel";
import { HelpHint, PermissionGate } from "@eduai/ui";
import { AI_TUTOR_HELP } from "~/lib/help/help-hints";
import { getCourseDetailTabs } from "~/lib/rbac/nav";
import { useCourseTopics } from "../hooks/useCourseTopics";
import { useShellCourseNav } from "~/components/layout/ShellCourseNavContext";
import { CourseSwitcher } from "~/components/layout/CourseSwitcher";
import { PaginationControls } from "~/components/common/PaginationControls";
import { ListSearchInput } from "~/components/common/ListSearchInput";
import { MoveToPositionDialog } from "~/components/common/MoveToPositionDialog";
import {
  absoluteOrdinal,
  movedRowIndex,
  parseListUrlParams,
  redirectPastEnd,
} from "~/lib/list-params";
import { RouteErrorState } from "~/components/common/RouteErrorState";
import { publishedCount, treeCounts } from "~/lib/tree-counts";
import { setupSteps } from "~/lib/setup-steps";

/**
 * Loads the course header and its modules in parallel. Throws a 400 Response
 * if the route param isn't numeric so the router renders the error boundary.
 */
export async function clientLoader({ params, request }: Route.ClientLoaderArgs) {
  await requireClientUser(["INSTRUCTOR", "UNIT_ADMIN", "TA", "ADMIN"]);
  const courseId = Number(params.courseId);
  if (!Number.isFinite(courseId)) {
    throw new Response("Invalid course id", { status: 400 });
  }

  // #1207: page and search both live in the URL, so the list is bookmarkable
  // and survives reload. `search` is applied server-side — nothing below
  // filters `modulesPage.data` again.
  const { page, search } = parseListUrlParams(request);

  const [course, modulesPage] = await Promise.all([
    api.courseById(courseId),
    api.modulesForCourse(courseId, { page, search }),
  ]);

  redirectPastEnd(request, {
    page,
    total: modulesPage.total,
    pageSize: modulesPage.pageSize,
  });

  return {
    course,
    modules: modulesPage.data,
    modulesTotal: modulesPage.total,
    moduleCounts: treeCounts(modulesPage),
    page: modulesPage.page,
    pageSize: modulesPage.pageSize,
    search,
  };
}

/**
 * Question Maker's "Send to AI Tutor" lands here with `?bankQuestionId=`. One
 * question: which lesson gets it. "Add here" opens that lesson's Add activity
 * dialog, already filled in. Server errors (not shared, wrong course, long
 * answer) replace the card so the instructor sees why.
 */
function SendToLessonCard({
  courseId,
  bankQuestionId,
  modules,
  onAddModule,
  onCancel,
}: {
  courseId: number;
  bankQuestionId: string;
  // shortcut: the modules on the current page (25 by default); fetch the full tree if courses outgrow one page.
  modules: Module[];
  onAddModule: () => void;
  onCancel: () => void;
}) {
  const [question, setQuestion] = useState<BankQuestion | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lessonsByModule, setLessonsByModule] = useState<Map<number, Lesson[]> | null>(null);
  const moduleIds = modules.map((module) => module.id).join(",");

  useEffect(() => {
    let cancelled = false;
    setError(null);
    api
      .getBankQuestion(courseId, bankQuestionId)
      .then((bankQuestion) => {
        if (!cancelled) setQuestion(bankQuestion);
      })
      .catch((caught: Error) => {
        if (!cancelled) setError(caught.message);
      });
    return () => {
      cancelled = true;
    };
  }, [courseId, bankQuestionId]);

  useEffect(() => {
    let cancelled = false;
    Promise.all(
      modules.map(async (module) => {
        const page = await api.lessonsForModule(module.id, { pageSize: FULL_TREE_READ_PAGE_SIZE });
        return [module.id, page.data] as const;
      }),
    )
      .then((entries) => {
        if (!cancelled) setLessonsByModule(new Map(entries));
      })
      .catch(() => {
        if (!cancelled) setError("Could not load this course's lessons. Refresh to try again.");
      });
    return () => {
      cancelled = true;
    };
    // `modules` is a new array on every refresh; `moduleIds` is its identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moduleIds]);

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          <span>{error}</span>
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            Dismiss
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const modulesWithLessons = modules.filter(
    (module) => (lessonsByModule?.get(module.id)?.length ?? 0) > 0,
  );
  const lessonLink = (lessonId: number) =>
    `/instructor/lesson/${lessonId}?bankQuestionId=${encodeURIComponent(bankQuestionId)}`;

  return (
    <Card role="region" aria-label="Choose a lesson for this question" className="space-y-4 p-5">
      <p className="line-clamp-3 text-base text-foreground">
        Add <strong>{question ? `"${question.content}"` : "this question"}</strong> to which lesson?
      </p>
      {lessonsByModule === null ? (
        <p className="text-sm text-muted-foreground">Loading lessons…</p>
      ) : modulesWithLessons.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <span>Create a lesson first, then send the question again.</span>
          {modules.length === 0 ? (
            <Button type="button" size="sm" onClick={onAddModule}>
              <IconPlus className="size-4" aria-hidden="true" />
              Add module
            </Button>
          ) : (
            <Button asChild size="sm">
              <Link to={`/instructor/module/${modules[0].id}`}>Open {modules[0].title}</Link>
            </Button>
          )}
        </div>
      ) : (
        <ul className="space-y-3">
          {modulesWithLessons.map((module) => (
            <li key={module.id} className="space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {module.title}
              </p>
              <ul className="divide-y divide-border rounded-md border border-border">
                {lessonsByModule.get(module.id)?.map((lesson) => (
                  <li key={lesson.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="text-sm text-foreground">{lesson.title}</span>
                    <Button asChild size="sm" variant="outline">
                      <Link to={lessonLink(lesson.id)} aria-label={`Add here: ${lesson.title}`}>
                        Add here
                      </Link>
                    </Button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
        Cancel
      </Button>
    </Card>
  );
}

/** The search param that picks a course section; absent means Content. */
const COURSE_TAB_PARAM = "tab";

function searchWithoutTab(url: URL): string {
  const params = new URLSearchParams(url.search);
  params.delete(COURSE_TAB_PARAM);
  // Read only by the "Send to AI Tutor" card, never by the loader.
  params.delete("bankQuestionId");
  return params.toString();
}

/**
 * Picking a section from the course menu only changes `?tab=`, which the
 * loader never reads — so skip refetching the course and its modules for it.
 * Same for dismissing the `?bankQuestionId=` card.
 */
export function shouldRevalidate({
  currentUrl,
  nextUrl,
  formMethod,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  const onlyTabChanged =
    !formMethod &&
    currentUrl.pathname === nextUrl.pathname &&
    currentUrl.search !== nextUrl.search &&
    searchWithoutTab(currentUrl) === searchWithoutTab(nextUrl);
  return onlyTabChanged ? false : defaultShouldRevalidate;
}

/**
 * Module list for one course. Hosts module creation, the cross-course import
 * panel, and the publish toggle whose enablement depends on the parent
 * course's published state.
 */
export default function InstructorCourseModules({ loaderData }: Route.ComponentProps) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigation = useNavigation();
  const { courseId } = useParams();
  const numericCourseId = courseId ? Number(courseId) : null;
  const { user } = useLocalUser();
  const perms = useAtPermissions();
  const {
    course,
    modules: initialModules,
    modulesTotal: initialModulesTotal,
    moduleCounts: initialModuleCounts,
    page,
    pageSize,
    search,
  } = loaderData;
  // #1644: gate staff tabs on the viewer's role *on this course* (from the
  // loader), not the global effective role — a global-effective TA who is only a
  // STUDENT here must not see staff tabs whose content the server 403s.
  const tabs = getCourseDetailTabs(
    user ? { id: user.id, role: user.role, authorizedUnits: user.authorizedUnits } : null,
    course.viewerRole ?? null,
  );
  // The section comes from `?tab=`, set by the shell's course menu. #1644: a
  // value this course doesn't offer (a stale link, or a course where the viewer
  // is only a STUDENT, so the staff sections are gone) lands on Content rather
  // than a blank page with every panel hidden.
  const requestedTab = searchParams.get(COURSE_TAB_PARAM);
  const bankQuestionId = searchParams.get("bankQuestionId");
  const activeTab = tabs.find((tab) => tab.id === requestedTab)?.id ?? "content";
  const tabKeys = tabs.map((tab) => tab.id).join(",");
  const courseNav = useMemo<CourseNavConfig | undefined>(() => {
    if (numericCourseId == null) return undefined;
    const href = `/instructor/courses/${numericCourseId}`;
    return {
      href,
      code: courseCode(course),
      term: termLabel(courseTerm(course), courseYear(course)),
      activeKey: activeTab,
      // The same switcher the module and lesson breadcrumbs carry, so changing
      // course never means going back to the list first.
      courseCrumb: (
        <CourseSwitcher
          courseId={numericCourseId}
          basePath="/instructor"
          currentTitle={course?.title || "Course"}
        />
      ),
      items: tabs.map((tab) => ({
        key: tab.id,
        label: tab.label,
        href: tab.id === "content" ? href : `${href}?${COURSE_TAB_PARAM}=${tab.id}`,
      })),
    };
    // `tabs` is rebuilt every render; `tabKeys` is its identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [numericCourseId, course, activeTab, tabKeys]);
  useShellCourseNav(courseNav);
  const accentColor = accentForCourse(course);
  const courseTopics = useCourseTopics(numericCourseId);
  const [modules, setModules] = useState<Module[]>(initialModules);
  // `total` is state, not a loader constant — refresh/create/import all replace
  // `modules`, and the pager reads this.
  const [modulesTotal, setModulesTotal] = useState(initialModulesTotal);
  // `modulesTotal` counts search matches; the banner and steps need the course's.
  const [moduleCounts, setModuleCounts] = useState(initialModuleCounts);
  // #1207: reorder is no longer disabled past the page bound — a drag persists
  // an absolute ordinal via `PATCH /modules/:id/position`, so the rows this
  // page never loaded get shifted server-side. It IS disabled while a search is
  // active: a filtered list hides the rows between two visible matches, so a
  // drop index doesn't describe a real destination.
  const [movingModule, setMovingModule] = useState<Module | null>(null);
  const searching = search !== "";
  const [title, setTitle] = useState("");
  // Optional at creation time, same field the edit dialog writes. Without it a
  // description could only be added after the fact, from the card kebab.
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [availableCourses, setAvailableCourses] = useState<Course[]>([]);
  const [selectedSourceCourseId, setSelectedSourceCourseId] = useState<number | null>(null);
  const [sourceModules, setSourceModules] = useState<Module[]>([]);
  const [loadingSourceCourses, setLoadingSourceCourses] = useState(false);
  const [loadingSourceModules, setLoadingSourceModules] = useState(false);
  const [selectedModuleIds, setSelectedModuleIds] = useState<Set<number>>(new Set());
  const [importing, setImporting] = useState(false);
  const [publishingId, setPublishingId] = useState<number | null>(null);
  const [editingModule, setEditingModule] = useState<Module | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingModule, setDeletingModule] = useState<Module | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pendingPublish, setPendingPublish] = useState<{
    id: number;
    isPublished: boolean;
    title: string;
  } | null>(null);
  // Unpublished lessons of the module being published; null until loaded.
  const [cascadeLessons, setCascadeLessons] = useState<Lesson[] | null>(null);
  const [alsoPublishLessons, setAlsoPublishLessons] = useState(true);
  const cascadeRequestIdRef = useRef(0);
  const [reorderingModules, setReorderingModules] = useState(false);
  const { requestToggle: requestCoursePublish, dialog: coursePublishDialog } =
    useCoursePublishToggle();
  const modulesRequestIdRef = useRef(0);

  const [oModules, addModuleOpt] = useOptimistic(
    modules,
    (state, patch: (items: Module[]) => Module[]) => patch(state),
  );

  // React 19 derived-state-during-render pattern: when the loader replaces
  // `initialModules` (e.g. after a navigation back to this route), reset the
  // local mutable copy so the optimistic layer is rebuilt from fresh server
  // truth without an effect-driven flash.
  const [prevInitialModules, setPrevInitialModules] = useState(initialModules);
  if (initialModules !== prevInitialModules) {
    setPrevInitialModules(initialModules);
    setModules(initialModules);
    setModulesTotal(initialModulesTotal);
    setModuleCounts(initialModuleCounts);
  }

  const goToPage = (nextPage: number) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("page", String(nextPage));
        return next;
      },
      { preventScrollReset: false },
    );
  };

  // Narrowing the term invalidates the current page number, so reset to page 1
  // alongside it — otherwise `?page=7` against 3 pages of matches would bounce
  // through the loader's past-the-end redirect on every keystroke.
  const setModuleSearch = (term: string) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (term === "") next.delete("search");
      else next.set("search", term);
      next.delete("page");
      return next;
    });
  };

  // Refetch the CURRENT page and term (#1207) — refetching page 1 would jump
  // the user somewhere else after every create/delete/reorder.
  const refreshModules = async () => {
    if (!numericCourseId) return;
    try {
      const modulesData = await api.modulesForCourse(numericCourseId, { page, search });
      setModules(modulesData.data);
      setModulesTotal(modulesData.total);
      setModuleCounts(treeCounts(modulesData));
    } catch (error) {
      console.error("Failed to refresh modules", error);
    }
  };

  /**
   * Land the instructor on the page that actually contains a just-created
   * module (#1207).
   *
   * A new module is appended, so it lands on the last page — while the pager is
   * usually sitting on an earlier one, and an active search almost certainly
   * doesn't match the new title. Plain `refreshModules()` would then redraw the
   * same rows, the dialog would close over an unchanged grid, and the create
   * would read as a silent failure.
   */
  const revealNewestModule = async () => {
    // `+ 1`: state still holds the pre-create count. `modulesTotal` counts
    // matches while a search is active, so ask the server for the real count.
    let unfilteredTotal = modulesTotal + 1;
    if (searching && numericCourseId) {
      try {
        unfilteredTotal = (await api.modulesForCourse(numericCourseId, { page: 1, search: "" }))
          .total;
      } catch (error) {
        console.error("Failed to count modules after create", error);
      }
    }

    const lastPage = Math.max(1, Math.ceil(unfilteredTotal / pageSize));
    if (searching || page !== lastPage) {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete("search");
        next.set("page", String(lastPage));
        return next;
      });
      return;
    }
    await refreshModules();
  };

  const ensureSourceCoursesLoaded = () => {
    if (availableCourses.length > 0) return;
    setLoadingSourceCourses(true);
    api
      .listCourses()
      .then((page) => {
        const data = page.data;
        const nextCourses = numericCourseId
          ? data.filter((course: Course) => course.id !== numericCourseId)
          : data;
        setAvailableCourses(nextCourses);
      })
      .catch((error) => console.error("Failed to load courses", error))
      .finally(() => setLoadingSourceCourses(false));
  };

  // Picking a different source course triggers a module fetch. The
  // request-id ref guards against an out-of-order response from a previously
  // selected course overwriting the current selection's modules.
  const handleSourceCourseSelection = async (nextCourseId: number | null) => {
    const requestId = ++modulesRequestIdRef.current;
    setSelectedSourceCourseId(nextCourseId);
    setSourceModules([]);
    setSelectedModuleIds(new Set());

    if (nextCourseId == null) {
      setLoadingSourceModules(false);
      return;
    }

    setLoadingSourceModules(true);
    try {
      const data = await api.modulesForCourse(nextCourseId, {
        pageSize: FULL_TREE_READ_PAGE_SIZE,
      });
      if (modulesRequestIdRef.current === requestId) {
        setSourceModules(data.data);
      }
    } catch (error) {
      if (modulesRequestIdRef.current === requestId) {
        console.error("Failed to load modules for course", error);
        setSourceModules([]);
      }
    } finally {
      if (modulesRequestIdRef.current === requestId) {
        setLoadingSourceModules(false);
      }
    }
  };

  const onCreateModule = async (event: FormEvent) => {
    event.preventDefault();
    if (!numericCourseId || !title.trim()) return;
    setCreating(true);
    try {
      const payload: ModuleCreatePayload = { title: title.trim() };
      // Omit rather than send "" — the column is nullable and a blank string
      // would render as an empty description line on the card.
      if (description.trim()) payload.description = description.trim();
      await api.createModule(numericCourseId, payload);
      setTitle("");
      setDescription("");
      setCreateOpen(false);
      await revealNewestModule();
    } catch (error) {
      console.error("Failed to create module", error);
    } finally {
      setCreating(false);
    }
  };

  // The import dialog lazy-loads the copy-from course list the first time it
  // opens, and clears any in-flight source selection when it closes so a
  // reopened dialog starts clean.
  const handleImportOpenChange = (open: boolean) => {
    if (open) {
      ensureSourceCoursesLoaded();
    } else {
      void handleSourceCourseSelection(null);
    }
    setShowImport(open);
  };

  const toggleModuleSelection = (moduleId: number) => {
    setSelectedModuleIds((prev) => {
      const next = new Set(prev);
      if (next.has(moduleId)) next.delete(moduleId);
      else next.add(moduleId);
      return next;
    });
  };

  const onImport = async () => {
    if (!numericCourseId || selectedSourceCourseId == null || selectedModuleIds.size === 0) return;
    setImporting(true);
    try {
      await api.importIntoCourse(numericCourseId, {
        sourceCourseId: selectedSourceCourseId,
        moduleIds: Array.from(selectedModuleIds),
      });
      setShowImport(false);
      await handleSourceCourseSelection(null);
      await refreshModules();
    } catch (error) {
      console.error("Import failed", error);
    } finally {
      setImporting(false);
    }
  };

  const togglePublish = async (moduleId: number, currentlyPublished: boolean): Promise<boolean> => {
    // Optimistic update via useOptimistic
    addModuleOpt((items) =>
      items.map((m) => (m.id === moduleId ? { ...m, isPublished: !currentlyPublished } : m)),
    );
    setPublishingId(moduleId);

    try {
      const updated = currentlyPublished
        ? await api.unpublishModule(moduleId)
        : await api.publishModule(moduleId);
      // Confirm with server response
      setModules((prev) => prev.map((m) => (m.id === moduleId ? updated : m)));
      return true;
    } catch (error) {
      console.error("Failed to toggle publish status", error);
      // Rollback on error to clear optimistic change
      setModules((prev) =>
        prev.map((m) => (m.id === moduleId ? { ...m, isPublished: currentlyPublished } : m)),
      );
      return false;
    } finally {
      setPublishingId((current) => (current === moduleId ? null : current));
    }
  };

  const requestModulePublish = (m: Module) => {
    setPendingPublish({ id: m.id, isPublished: m.isPublished, title: m.title });
    setAlsoPublishLessons(true);
    setCascadeLessons(null);
    if (m.isPublished) return;
    const requestId = ++cascadeRequestIdRef.current;
    unpublishedLessons(m.id)
      .then((lessons) => {
        if (cascadeRequestIdRef.current === requestId) setCascadeLessons(lessons);
      })
      .catch((error) => console.error("Failed to load module lessons", error));
  };

  // #2157: publish the module first, then its lessons (the server needs that order).
  const confirmModulePublish = async (
    target: { id: number; isPublished: boolean; title: string },
    withLessons: boolean,
    knownLessons: Lesson[] | null,
  ) => {
    const ok = await togglePublish(target.id, target.isPublished);
    if (!ok || target.isPublished || !withLessons) return;
    try {
      const lessons = knownLessons ?? (await unpublishedLessons(target.id));
      if (lessons.length === 0) return;
      const { published, failed } = await publishLessons(lessons);
      if (failed > 0) {
        toast.error(
          `Published "${target.title}", but ${failed} of ${lessons.length} lessons couldn't be published.`,
        );
      } else {
        toast.success(
          `Published "${target.title}" and its ${published} ${published === 1 ? "lesson" : "lessons"}.`,
        );
      }
    } catch (error) {
      console.error("Failed to publish module lessons", error);
      toast.error(`Published "${target.title}", but its lessons couldn't be published.`);
    }
  };

  /**
   * Persist a single module move to an absolute ordinal (#1207).
   *
   * Both entry points land here: a drag supplies the row's new index on the
   * current page, which becomes `(page - 1) * pageSize + index`; the "Move to
   * position…" dialog supplies the ordinal directly. Sending one ordinal rather
   * than a full ordered id list is what lets this work on page 3 — the server
   * shifts the siblings this page never loaded.
   *
   * The page is refetched afterwards rather than patched locally, because a
   * move can push this row (or another) onto a different page entirely.
   */
  const moveModule = async (moduleId: number, targetOrdinal: number) => {
    const current = modules;
    setReorderingModules(true);
    try {
      await api.moveModuleToPosition(moduleId, targetOrdinal);
      await refreshModules();
    } catch (error) {
      console.error("Failed to move module", error);
      toast.error("Failed to reorder modules. The previous order was restored.");
      setModules(current);
    } finally {
      setReorderingModules(false);
      setMovingModule(null);
    }
  };

  // Drag-drop handler. `SortableProvider` hands back the ids in their new
  // on-page order; `movedRowIndex` recovers which row was dragged.
  const reorderModulesList = async (orderedIds: number[]) => {
    if (!numericCourseId || searching) return;
    const previousIds = modules.map((m) => m.id);
    const movedIndex = movedRowIndex(orderedIds, previousIds);
    if (movedIndex === -1) return;

    const byId = new Map(modules.map((m) => [m.id, m]));
    const next = orderedIds.map((id) => byId.get(id)).filter(Boolean) as Module[];
    if (next.length !== modules.length) {
      // Dropped order came from a stale render (list changed mid-drag); refetch
      // rather than persisting a move against a list we no longer have.
      toast.error("The module list changed while reordering. Refreshing — please try again.");
      await refreshModules();
      return;
    }
    // Show the dropped order immediately so the card doesn't snap back while
    // the request is in flight.
    setModules(next);

    await moveModule(orderedIds[movedIndex], absoluteOrdinal(page, pageSize, movedIndex));
  };

  const openEditModule = (module: Module) => {
    setEditingModule(module);
    setEditTitle(module.title);
    setEditDescription(module.description ?? "");
  };

  const onSaveEdit = async (event: FormEvent) => {
    event.preventDefault();
    if (!editingModule || !editTitle.trim()) return;
    setSavingEdit(true);
    try {
      await api.updateModule(editingModule.id, {
        title: editTitle.trim(),
        description: editDescription.trim() || null,
      });
      setEditingModule(null);
      await refreshModules();
    } catch (error) {
      console.error("Failed to update module", error);
    } finally {
      setSavingEdit(false);
    }
  };

  const onConfirmDelete = async () => {
    if (!deletingModule) return;
    setDeleting(true);
    try {
      await api.deleteModule(deletingModule.id);
      setDeletingModule(null);
      await refreshModules();
    } catch (error) {
      console.error("Failed to delete module", error);
    } finally {
      setDeleting(false);
    }
  };

  const firstUnpublishedModule = oModules.find((m) => !m.isPublished);
  const publishedModules = publishedCount(moduleCounts, oModules);
  const firstModuleHref = oModules[0] ? `/instructor/module/${oModules[0].id}` : undefined;

  return (
    <DetailPageScaffold
      padding="app"
      hero={
        <CourseHeader
          eyebrow={`${courseCode(course)} · ${termLabel(courseTerm(course), courseYear(course))}`}
          title={courseName(course)}
          accentColor={accentColor}
          badges={<BannerBadge>{course.isPublished ? "Published" : "Unpublished"}</BannerBadge>}
          meta={
            activeTab === "content" && course.description ? (
              <span className="line-clamp-2">{course.description}</span>
            ) : undefined
          }
          // Topics only on Content, so the other sections keep a slim banner.
          // #1207: the chips show a page of topics; "+N more" says so.
          topics={
            activeTab === "content"
              ? [
                  ...courseTopics.topics.map((topic) => topic.name),
                  ...(courseTopics.total > courseTopics.topics.length
                    ? [`+${courseTopics.total - courseTopics.topics.length} more`]
                    : []),
                ]
              : []
          }
          topicsAction={
            activeTab === "content" ? (
              <CourseTopicsHeroAction course={course} courseTopics={courseTopics} />
            ) : undefined
          }
          actions={
            <>
              {/* #1660: TA excluded — a TA already has a real (non-preview)
                  view of this course via /student. */}
              {perms.canPreviewAsStudent && numericCourseId != null ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={BANNER_SECONDARY_ACTION_CLASS}
                  onClick={() => navigate(`/student/courses/${numericCourseId}`)}
                >
                  <IconEye className="size-4" aria-hidden="true" />
                  Preview as student
                </Button>
              ) : null}
              <PermissionGate allow={perms.canManageContent}>
                <Button
                  type="button"
                  size="sm"
                  className={BANNER_PRIMARY_ACTION_CLASS}
                  onClick={() => setCreateOpen(true)}
                >
                  <IconPlus className="size-4" aria-hidden="true" />
                  Add module
                </Button>
              </PermissionGate>
            </>
          }
          menu={
            <CourseBannerMenu
              course={course}
              canPublish={perms.canPublishContent}
              onTogglePublish={() => requestCoursePublish(course)}
            />
          }
        />
      }
    >
      {/* Sections are picked from the shell's course menu (`?tab=`), so there
          is no tab list; each panel is a labelled region instead of a
          tabpanel pointing at a trigger that no longer exists. */}
      <PageTabs value={activeTab}>
        <PageTabsContent
          value="content"
          className="space-y-6"
          role="region"
          aria-labelledby={undefined}
          aria-label="Content"
        >
          {perms.canManageContent && bankQuestionId && numericCourseId != null && (
            <SendToLessonCard
              courseId={numericCourseId}
              bankQuestionId={bankQuestionId}
              modules={modules}
              onAddModule={() => setCreateOpen(true)}
              onCancel={() =>
                setSearchParams(
                  (prev) => {
                    const next = new URLSearchParams(prev);
                    next.delete("bankQuestionId");
                    return next;
                  },
                  { replace: true },
                )
              }
            />
          )}
          {!perms.canManageContent && bankQuestionId && (
            <Alert>
              <AlertDescription>
                Only the course lead or a unit admin can add activities to this course. Ask them to
                send this question from Question Maker.
              </AlertDescription>
            </Alert>
          )}

          {perms.canManageContent && (
            <CourseNextSteps
              scope={`course-${course.id}`}
              steps={setupSteps({
                hasModule: moduleCounts.all > 0,
                hasLesson: (course.contentCounts?.lessons ?? 0) > 0,
                hasActivity: (course.contentCounts?.activities ?? 0) > 0,
                published: course.isPublished && publishedModules > 0,
                publishDetail: !course.isPublished
                  ? "Publish the course, then a module with its lessons. Students only see what is published."
                  : publishedModules > 0
                    ? "Students can see this course and its published modules."
                    : "The course is published. Publish a module with its lessons so students see it.",
                actions: {
                  module: { onSelect: () => setCreateOpen(true) },
                  // A lesson or activity is added from inside a module.
                  lesson: firstModuleHref ? { href: firstModuleHref } : undefined,
                  activity: firstModuleHref ? { href: firstModuleHref } : undefined,
                  publish: !perms.canPublishContent
                    ? undefined
                    : !course.isPublished
                      ? { onSelect: () => requestCoursePublish(course) }
                      : firstUnpublishedModule
                        ? { onSelect: () => requestModulePublish(firstUnpublishedModule) }
                        : undefined,
                },
              })}
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1.5">
              <h2 className="text-lg font-semibold text-foreground">
                Modules
                <span className="ml-1.5 text-sm font-normal text-muted-foreground">
                  ({moduleCounts.all})
                </span>
              </h2>
              <HelpHint {...AI_TUTOR_HELP.publishingHierarchy} LinkComponent={Link} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ListSearchInput
                value={search}
                label="Search modules"
                placeholder="Search modules…"
                onSearchChange={setModuleSearch}
              />
              <PermissionGate allow={perms.canManageContent}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleImportOpenChange(true)}
                >
                  <IconDownload className="size-4" aria-hidden="true" />
                  Import
                </Button>
              </PermissionGate>
            </div>
          </div>
          {searching && perms.canManageContent ? (
            <p className="text-sm text-muted-foreground">Clear the search to reorder modules.</p>
          ) : null}

          <PermissionGate allow={perms.canManageContent}>
            <Dialog
              open={createOpen}
              onOpenChange={(open) => {
                if (!creating) setCreateOpen(open);
              }}
            >
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Add module</DialogTitle>
                  <DialogDescription>
                    A module is a unit of {course.title}, like "Intro to Python". Its lessons are
                    the topics inside it, like "Variables" and "Loops".
                  </DialogDescription>
                </DialogHeader>
                <form onSubmit={onCreateModule} className="grid gap-4 py-2">
                  <div className="grid gap-2">
                    <Label htmlFor="new-module-title">Module title</Label>
                    <Input
                      id="new-module-title"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="e.g. Intro to Python"
                      autoFocus
                      required
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="new-module-description">Description</Label>
                    <Textarea
                      id="new-module-description"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Optional — what this module covers"
                      rows={3}
                    />
                  </div>
                  <DialogFooter>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setCreateOpen(false)}
                      disabled={creating}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" disabled={creating || !title.trim()}>
                      {creating ? "Adding…" : "Add module"}
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          </PermissionGate>

          <PermissionGate allow={perms.canManageContent}>
            <Dialog
              open={editingModule !== null}
              onOpenChange={(open) => {
                if (!savingEdit && !open) setEditingModule(null);
              }}
            >
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Edit module</DialogTitle>
                  <DialogDescription>Update the module title and description.</DialogDescription>
                </DialogHeader>
                <form onSubmit={onSaveEdit} className="grid gap-4 py-2">
                  <div className="grid gap-2">
                    <Label htmlFor="edit-module-title">Module title</Label>
                    <Input
                      id="edit-module-title"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      placeholder="e.g. Getting started"
                      autoFocus
                      required
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="edit-module-description">Description</Label>
                    <Textarea
                      id="edit-module-description"
                      value={editDescription}
                      onChange={(e) => setEditDescription(e.target.value)}
                      placeholder="Optional — what this module covers"
                      rows={3}
                    />
                  </div>
                  <DialogFooter>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setEditingModule(null)}
                      disabled={savingEdit}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" disabled={savingEdit || !editTitle.trim()}>
                      {savingEdit ? "Saving…" : "Save changes"}
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          </PermissionGate>

          <PermissionGate allow={perms.canManageContent}>
            <Dialog
              open={deletingModule !== null}
              onOpenChange={(open) => {
                if (!deleting && !open) setDeletingModule(null);
              }}
            >
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Delete module</DialogTitle>
                  <DialogDescription>
                    Delete{" "}
                    <span className="font-semibold text-foreground">{deletingModule?.title}</span>?
                    This removes its lessons and activities and can't be undone.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setDeletingModule(null)}
                    disabled={deleting}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={onConfirmDelete}
                    disabled={deleting}
                  >
                    {deleting ? "Deleting…" : "Delete module"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </PermissionGate>

          <PermissionGate allow={perms.canManageContent}>
            <Dialog open={showImport} onOpenChange={handleImportOpenChange}>
              <DialogContent className="sm:max-w-2xl">
                <DialogHeader>
                  <DialogTitle>Import modules</DialogTitle>
                  <DialogDescription>
                    Copy modules — along with their lessons and activities — from another course
                    into {course.title}.
                  </DialogDescription>
                </DialogHeader>

                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="import-source-course">Choose course to copy</Label>
                    <Select
                      value={selectedSourceCourseId != null ? String(selectedSourceCourseId) : ""}
                      onValueChange={(value) => {
                        const nextValue = value ? Number(value) : null;
                        void handleSourceCourseSelection(nextValue);
                      }}
                    >
                      <SelectTrigger id="import-source-course" className="w-full">
                        <SelectValue placeholder="Select course…" />
                      </SelectTrigger>
                      <SelectContent>
                        {availableCourses.map((sourceCourse) => (
                          <SelectItem key={sourceCourse.id} value={String(sourceCourse.id)}>
                            {sourceCourse.title}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {loadingSourceCourses && (
                      <p className="text-xs text-muted-foreground">Loading courses…</p>
                    )}
                    {!loadingSourceCourses && availableCourses.length === 0 && (
                      <p className="text-xs text-muted-foreground">
                        You don't have another course to copy from yet.
                      </p>
                    )}
                  </div>

                  {selectedSourceCourseId == null ? (
                    <p className="text-sm text-muted-foreground">
                      Select a course to preview its modules.
                    </p>
                  ) : loadingSourceModules ? (
                    <p className="text-sm text-muted-foreground">Loading modules…</p>
                  ) : sourceModules.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      Selected course has no modules yet.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      <p className="text-sm text-muted-foreground">
                        Select modules to import (lessons and activities included).
                      </p>
                      <div className="grid max-h-[320px] gap-3 overflow-y-auto pr-1 sm:grid-cols-2">
                        {sourceModules.map((module) => (
                          <label
                            key={module.id}
                            className={`cursor-pointer rounded-[var(--radius-lg)] border p-4 transition ${
                              selectedModuleIds.has(module.id)
                                ? "border-primary bg-primary/5 ring-2 ring-primary/30"
                                : "border-border hover:border-primary/50"
                            }`}
                          >
                            <input
                              type="checkbox"
                              className="sr-only"
                              checked={selectedModuleIds.has(module.id)}
                              onChange={() => toggleModuleSelection(module.id)}
                            />
                            <div className="font-semibold text-foreground">{module.title}</div>
                            {module.description && (
                              <div className="mt-1 text-xs text-muted-foreground">
                                {module.description}
                              </div>
                            )}
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => handleImportOpenChange(false)}
                    disabled={importing}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    onClick={onImport}
                    disabled={
                      importing || selectedSourceCourseId == null || selectedModuleIds.size === 0
                    }
                  >
                    {importing
                      ? "Importing…"
                      : selectedModuleIds.size > 0
                        ? `Import ${selectedModuleIds.size} module${selectedModuleIds.size === 1 ? "" : "s"}`
                        : "Import modules"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </PermissionGate>

          {oModules.length === 0 ? (
            <Card>
              <EmptyState
                icon={<IconLayoutGrid size={22} aria-hidden="true" />}
                title={searching ? "No modules match your search." : "No modules yet."}
                description={
                  searching || !perms.canManageContent
                    ? undefined
                    : "Add a module, or import one from another course to get started."
                }
              />
            </Card>
          ) : (
            <SortableProvider
              ids={oModules.map((m) => m.id)}
              onReorder={reorderModulesList}
              strategy="list"
              disabled={
                !perms.canManageContent || modulesTotal < 2 || reorderingModules || searching
              }
            >
              <ContentList label="Modules">
                {oModules.map((m, idx) => {
                  const blocked = !m.isPublished && !course?.isPublished;
                  const tooltipMessage = blocked
                    ? `Publish ${m.title} after publishing ${course?.title ?? "the parent course"}.`
                    : null;
                  const busy = publishingId === m.id;
                  const canReorder = perms.canManageContent && modulesTotal > 1 && !searching;
                  return (
                    <SortableItem key={m.id} id={m.id} disabled={!canReorder}>
                      {({ handleProps }) => (
                        <ContentListRow
                          kind="Module"
                          // Absolute ordinal, so numbering continues across
                          // pages instead of restarting at 1 on page 2.
                          orderLabel={String(absoluteOrdinal(page, pageSize, idx) + 1).padStart(
                            2,
                            "0",
                          )}
                          title={titleName(m.title)}
                          summary={m.description}
                          href={`/instructor/module/${m.id}`}
                          accentColor={accentColor}
                          isPublished={m.isPublished}
                          leading={
                            canReorder ? (
                              <DragHandle
                                handleProps={handleProps}
                                label={`Drag to reorder ${m.title}`}
                              />
                            ) : undefined
                          }
                          menu={
                            perms.canPublishContent || perms.canManageContent ? (
                              <PublishMenu
                                isPublished={m.isPublished}
                                pending={busy}
                                blockedReason={tooltipMessage}
                                itemLabel="module"
                                itemTitle={titleName(m.title)}
                                onToggle={
                                  perms.canPublishContent
                                    ? () => {
                                        if (busy || blocked) return;
                                        requestModulePublish(m);
                                      }
                                    : undefined
                                }
                                onEdit={
                                  perms.canManageContent ? () => openEditModule(m) : undefined
                                }
                                onDelete={
                                  perms.canManageContent ? () => setDeletingModule(m) : undefined
                                }
                                // Cross-page move: drag can only reach rows on
                                // this page (#1207).
                                onMove={
                                  perms.canManageContent && modulesTotal > 1 && !searching
                                    ? () => setMovingModule(m)
                                    : undefined
                                }
                              />
                            ) : undefined
                          }
                        />
                      )}
                    </SortableItem>
                  );
                })}
              </ContentList>
            </SortableProvider>
          )}

          <PaginationControls
            page={page}
            pageSize={pageSize}
            total={modulesTotal}
            onPageChange={goToPage}
            disabled={navigation.state === "loading" || reorderingModules}
          />
        </PageTabsContent>

        {tabs.some((tab) => tab.id === "feedback") && (
          <PageTabsContent
            value="feedback"
            role="region"
            aria-labelledby={undefined}
            aria-label="Feedback"
          >
            {numericCourseId ? <CourseFeedbackPanel courseId={numericCourseId} /> : null}
          </PageTabsContent>
        )}

        {tabs.some((tab) => tab.id === "submissions") && (
          <PageTabsContent
            value="submissions"
            role="region"
            aria-labelledby={undefined}
            aria-label="Submissions"
          >
            {numericCourseId ? <CourseSubmissionsPanel courseId={numericCourseId} /> : null}
          </PageTabsContent>
        )}

        {tabs.some((tab) => tab.id === "analytics") && (
          <PageTabsContent
            value="analytics"
            className="space-y-6"
            role="region"
            aria-labelledby={undefined}
            aria-label="Analytics"
          >
            {numericCourseId ? <CourseAnalyticsPanel courseId={numericCourseId} /> : null}
          </PageTabsContent>
        )}
      </PageTabs>
      <MoveToPositionDialog
        open={movingModule !== null}
        onOpenChange={(open) => {
          if (!open) setMovingModule(null);
        }}
        itemTitle={movingModule?.title ?? ""}
        itemNoun="module"
        currentPosition={
          movingModule
            ? absoluteOrdinal(
                page,
                pageSize,
                modules.findIndex((m) => m.id === movingModule.id),
              ) + 1
            : 1
        }
        total={modulesTotal}
        submitting={reorderingModules}
        onSubmit={(position) => {
          if (movingModule) return moveModule(movingModule.id, position);
        }}
      />
      <PublishConfirmDialog
        target={pendingPublish}
        onCancel={() => setPendingPublish(null)}
        onConfirm={() => {
          if (!pendingPublish) return;
          void confirmModulePublish(pendingPublish, alsoPublishLessons, cascadeLessons);
          setPendingPublish(null);
        }}
      >
        {cascadeLessons?.length === 0 ? null : (
          <Label className="flex items-center gap-2 text-sm font-normal">
            <Checkbox
              checked={alsoPublishLessons}
              onCheckedChange={(checked) => setAlsoPublishLessons(checked === true)}
            />
            {cascadeLessons
              ? `Also publish its ${cascadeLessons.length} ${cascadeLessons.length === 1 ? "lesson" : "lessons"}`
              : "Also publish its lessons"}
          </Label>
        )}
      </PublishConfirmDialog>
      {coursePublishDialog}
    </DetailPageScaffold>
  );
}

/**
 * A missing record, a malformed id, or a route this role may not open all land
 * on the generic 404 inside the shell — see `RouteErrorState`.
 */
export { RouteErrorState as ErrorBoundary };
